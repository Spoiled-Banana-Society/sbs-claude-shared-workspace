// Unified balance withdrawal: creates ONE withdrawalRequests doc that
// covers every pending prize the user has, and marks each prize as
// 'processing' via the prize_overlays layer. Admin then approves the
// single request, batches via Gnosis Safe, and marks paid — at which
// point the cascade in /api/admin/withdrawals/[id] flips every
// referenced prize to paid in one stroke.
//
// This is option B from the prize-balance redesign: one user click →
// one admin row → atomic settlement of N wins.
//
// Optionally accepts `prizeIds: string[]` to restrict which prizes
// get withdrawn (used by per-prize Withdraw buttons reusing the same
// flow). Without it, defaults to all currently-pending prizes.

export const dynamic = 'force-dynamic';

import { rateLimit, RATE_LIMITS } from '@/lib/rateLimit';
import { ApiError } from '@/lib/api/errors';
import { json, jsonError, parseBody, requireString } from '@/lib/api/routeUtils';
import { getPrivyUser } from '@/lib/auth';
import { createWithdrawal } from '@/lib/db';
import { getPersonaVerification, incrementCumulativeWithdrawals } from '@/lib/db-firestore';
import { tellAdminBlocked, withdrawBlockFor } from '@/lib/withdrawBlock';
import { needsW9, W9_REQUIRED } from '@/lib/taxGate';
import { logDirectWithdrawal } from '@/lib/offrampAudit';
import { markPrizesProcessing, getPrizeClaimStates } from '@/lib/prizeOverlay';
import { getPrizeHistoryForUser } from '@/lib/prizeHistory';
import { logger } from '@/lib/logger';
import { LOG_SOURCES } from '@/lib/logSources';
import type { PrizeWin } from '@/types';

const ETH_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;

async function fetchPendingWins(userId: string): Promise<PrizeWin[]> {
  // Same canonical merge the /api/prizes/history route serves (go-api
  // wins + synthetic prizes + overlay statuses) — called directly so we
  // can't diverge in how the two views compute "what's pending", and so
  // there's no unauthenticated HTTP self-call.
  const items = await getPrizeHistoryForUser(userId);
  return items.filter(
    (i): i is PrizeWin => i.type === 'win' && i.status === 'pending',
  );
}

export async function POST(req: Request) {
  const rateLimited = rateLimit(req, RATE_LIMITS.prizes);
  if (rateLimited) return rateLimited;

  try {
    // Authenticate AND authorize: verify the JWT, then require the request's
    // userId to be the caller's own wallet — an authenticated user must not be
    // able to settle another wallet's prizes.
    const { walletAddress } = await getPrivyUser(req);
    const body = await parseBody(req);
    const userIdRaw = requireString(body.userId, 'userId').trim();
    const userId = userIdRaw.toLowerCase();
    if (!ETH_ADDRESS_RE.test(userId)) {
      return jsonError('userId must be a valid wallet address', 400);
    }
    if (!walletAddress || walletAddress.toLowerCase() !== userId) {
      return jsonError('Forbidden — you can only withdraw from your own wallet', 403);
    }

    // method is the destination type. Always 'usdc' for now — money
    // gets paid out to the user's wallet via Gnosis Safe batch. The
    // 'bank' direct rail isn't implemented yet.
    const method: 'usdc' | 'bank' =
      body.method === 'bank' ? 'bank' : 'usdc';

    // Optional restriction list. If absent, settle all pending wins.
    const requestedPrizeIds: string[] | undefined = Array.isArray(body.prizeIds)
      ? (body.prizeIds.filter((s: unknown): s is string => typeof s === 'string' && !!s))
      : undefined;

    // Optional partial-amount cap. If provided, allocate prizes greedy
    // oldest-first up to (but not exceeding) this amount. If the typed
    // amount falls between prize boundaries (e.g. user typed $125 with
    // prizes of $100 and $50), the actual withdrawal is rounded DOWN
    // to the nearest valid sum ($100). Frontend should preview this
    // before submit so the user isn't surprised. Skipped when not set
    // (defaults to "withdraw all").
    const requestedAmount: number | undefined =
      typeof body.amount === 'number' && Number.isFinite(body.amount) && body.amount > 0
        ? body.amount
        : undefined;

    // KYC + block rules check.
    const verification = await getPersonaVerification(userId);
    if (!verification.tier1.verified) {
      return json(
        { requiresVerification: 'basic', message: 'Identity verification required before withdrawal' },
        403,
      );
    }

    // Passed the ID check but lives somewhere we can't pay: refuse here too, not just on the ID screen (Boris 2026-12-30).
    const block = withdrawBlockFor(verification);
    if (block) {
      await tellAdminBlocked(userId, verification, block);
      return jsonError(`${block.title}. ${block.message}`, 403);
    }

    // Pull pending wins (Go API + synthetic, with overlays applied).
    const pending = await fetchPendingWins(userId);

    // Sort oldest-first so partial allocations consume the longest-held
    // prizes first — fairer to the user (they get their old money out
    // before recent wins).
    pending.sort((a, b) => {
      const aDate = a.createdAt ?? '';
      const bDate = b.createdAt ?? '';
      return aDate.localeCompare(bDate);
    });

    const pool = requestedPrizeIds
      ? pending.filter((p) => requestedPrizeIds.includes(p.id))
      : pending;

    if (pool.length === 0) {
      return jsonError('No pending prizes to withdraw', 400);
    }

    // Apply requested-amount cap if given. Take prizes greedy in-order
    // until adding the next would exceed the cap. Whatever's selected
    // becomes the actual withdrawal — final amount may be less than
    // requested if the cap doesn't fall on a prize boundary.
    let targets = pool;
    if (typeof requestedAmount === 'number') {
      const selected: typeof pool = [];
      let runningTotal = 0;
      for (const p of pool) {
        if (runningTotal + p.amount > requestedAmount) break;
        selected.push(p);
        runningTotal += p.amount;
      }
      if (selected.length === 0) {
        // Their requested amount is below the smallest prize.
        const smallest = pool[0]?.amount ?? 0;
        return jsonError(
          `Amount too small — smallest available is $${smallest.toFixed(2)}`,
          400,
        );
      }
      targets = selected;
    }

    const totalAmount = targets.reduce((sum, p) => sum + (p.amount || 0), 0);
    if (totalAmount <= 0) {
      return jsonError('Total amount must be greater than zero', 400);
    }

    // $2,000 or more this year: a signed W-9, once. The ID check they already passed is enough (Boris 2026-12-30).
    if (await needsW9(userId, totalAmount, verification)) return json(W9_REQUIRED, 403);

    // Double-withdrawal guard. In the normal flow a prize that is
    // already 'processing' or 'paid' never reaches `targets` (the
    // history merge filters it out by overlay status). So this only
    // trips on a concurrent / duplicate submit — closing the race where
    // two requests both see the prizes as pending and each create a
    // withdrawal for the SAME prizes (the double-payout root cause).
    const targetIds = targets.map((t) => t.id);
    const claims = await getPrizeClaimStates(targetIds);
    const conflicting = targetIds.filter((id) => {
      const c = claims.get(id);
      return !!c && (c.status === 'processing' || c.status === 'paid');
    });
    if (conflicting.length > 0) {
      logger.warn('withdraw-all.already_in_flight', { userId, conflicting });
      return jsonError(
        'Some of these prizes are already being withdrawn or have been paid. Please refresh and try again.',
        409,
      );
    }

    // Use the first prize's draftId as the "primary" draftId on the
    // withdrawal doc — required by createWithdrawal for compat. The
    // prizeIds array is the authoritative source of which prizes are
    // being settled. Use the user's wallet as a fallback draftId for
    // synthetic prizes that don't carry one.
    const primaryDraftId = targets.find((t) => !!t.draftId)?.draftId || targets[0].id;

    const withdrawal = await createWithdrawal(
      userId,
      primaryDraftId,
      totalAmount,
      method,
      'pending',
    );

    // Persist the prizeIds list on the withdrawal doc so the admin
    // mark-paid cascade can find every prize this withdrawal settles.
    // createWithdrawal doesn't take prizeIds, so we patch the doc.
    try {
      const { getAdminFirestore, isFirestoreConfigured } = await import('@/lib/firebaseAdmin');
      if (isFirestoreConfigured()) {
        await getAdminFirestore()
          .collection('withdrawalRequests')
          .doc(withdrawal.id)
          .set(
            {
              prizeIds: targets.map((t) => t.id),
              walletAddress: userId,
            },
            { merge: true },
          );
      }
    } catch (err) {
      logger.warn('withdraw-all.patch_prizeIds_failed', { withdrawalId: withdrawal.id, err: (err as Error).message });
    }

    // Mark prizes as processing so they show as in-flight on the next
    // /prizes load. AWAITED (was fire-and-forget) so the 'processing'
    // lock is committed before we return — that's what makes the guard
    // above see a concurrent submit's claim and reject it. If the mark
    // itself fails we log critical but don't fail the request: the admin
    // pay route's double-payout backstop is the hard money guarantee.
    try {
      await markPrizesProcessing({
        prizeIds: targetIds,
        userId,
        withdrawalId: withdrawal.id,
      });
    } catch (err) {
      logger.error(LOG_SOURCES.prizes.MARK_PROCESSING_FAILED, {
        err,
        actor: userId,
        context: { withdrawalId: withdrawal.id, prizeIds: targetIds },
      });
    }

    // Track cumulative for KYC threshold.
    await incrementCumulativeWithdrawals(userId, totalAmount).catch((err) => logger.error(LOG_SOURCES.prizes.CUMULATIVE_INCREMENT_FAILED, { err, actor: userId, context: { totalAmount } }));

    // Audit log into offramp_attempts so admin sees this in Offramps.
    await logDirectWithdrawal({
      userId,
      walletAddress: userId,
      amount: totalAmount,
      method,
      withdrawalId: withdrawal.id,
      status: 'tx_pending',
      // No single draftId — multiple prizes consolidated.
    }).catch((err) => logger.error(LOG_SOURCES.prizes.OFFRAMP_AUDIT_FAILED, { err, actor: userId, context: { withdrawalId: withdrawal.id, totalAmount } }));

    return json({
      withdrawal: { ...withdrawal, prizeIds: targets.map((t) => t.id) },
      totalAmount,
      prizeCount: targets.length,
    }, 200);
  } catch (err) {
    if (err instanceof ApiError) return jsonError(err.message, err.status);
    console.error('withdraw-all failed:', err);
    return jsonError('Failed to process withdrawal', 500);
  }
}
