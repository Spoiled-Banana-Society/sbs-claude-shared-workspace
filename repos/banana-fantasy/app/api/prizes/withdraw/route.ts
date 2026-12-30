import { tellAdminBlocked, withdrawBlockFor } from '@/lib/withdrawBlock';
import { needsW9, W9_REQUIRED } from '@/lib/taxGate';
import { rateLimit, RATE_LIMITS } from "@/lib/rateLimit";
export const dynamic = "force-dynamic";
import { ApiError } from '@/lib/api/errors';
import { json, jsonError, parseBody, requireNumber, requireString } from '@/lib/api/routeUtils';
import { getPrivyUser } from '@/lib/auth';
import { createWithdrawal } from '@/lib/db';
import { getPersonaVerification, incrementCumulativeWithdrawals } from '@/lib/db-firestore';
import { logDirectWithdrawal } from '@/lib/offrampAudit';
import { logger } from '@/lib/logger';
import { LOG_SOURCES } from '@/lib/logSources';
import type { PrizeWithdrawal, WithdrawalStatus } from '@/types';


const API_BASE = process.env.NEXT_PUBLIC_SBS_API_URL || '';

async function readErrorMessage(res: Response): Promise<string | null> {
  try {
    const data = (await res.json()) as Record<string, unknown>;
    if (typeof data.message === 'string') return data.message;
    if (typeof data.error === 'string') return data.error;
  } catch {
    // ignore JSON parsing errors
  }
  try {
    const text = await res.text();
    return text ? text : null;
  } catch {
    return null;
  }
}

function normalizeWithdrawalStatus(value: unknown): WithdrawalStatus {
  if (value === 'pending' || value === 'processing' || value === 'completed' || value === 'failed') return value;
  return 'processing';
}

export async function POST(req: Request) {
  const rateLimited = rateLimit(req, RATE_LIMITS.prizes);
  if (rateLimited) return rateLimited;
  let actorId: string | undefined;
  try {
    // Authenticate AND authorize: verify the JWT, then require the request's
    // userId to be the caller's own wallet. Without this match an authenticated
    // user could trigger a withdrawal on another wallet's behalf (same gap the
    // founder-draft route closes by using the token's walletAddress).
    const { walletAddress } = await getPrivyUser(req);
    const body = await parseBody(req);
    const userId = requireString(body.userId, 'userId');
    if (!walletAddress || walletAddress.toLowerCase() !== userId.toLowerCase()) {
      return jsonError('Forbidden — you can only withdraw from your own wallet', 403);
    }
    actorId = userId;
    const draftId = requireString(body.draftId, 'draftId');
    const amount = requireNumber(body.amount, 'amount');
    const methodRaw = body.method;

    if (!userId.trim()) {
      return jsonError('User id is required', 400);
    }
    if (amount <= 0) {
      return jsonError('Amount must be greater than 0', 400);
    }
    // TODO: Validate `amount` against the user's actual prize records before creating a withdrawal.
    if (methodRaw !== 'usdc' && methodRaw !== 'bank') {
      return jsonError('Invalid withdrawal method', 400);
    }
    const method: PrizeWithdrawal['method'] = methodRaw;

    // Check Persona verification status before processing.
    // Lowercase to match the canonical key verify/submit writes under —
    // Privy returns wallets in checksum case, which would miss the doc.
    const verification = await getPersonaVerification(userId.toLowerCase());

    // Tier 1: First withdrawal — must have age + geo verification
    if (!verification.tier1.verified) {
      return json({ requiresVerification: 'basic', message: 'Age and location verification required before withdrawal' }, 403);
    }

    // Passed the ID check but lives somewhere we can't pay: refuse here too, not just on the ID screen (Boris 2026-12-30).
    const block = withdrawBlockFor(verification);
    if (block) {
      await tellAdminBlocked(userId.toLowerCase(), verification, block);
      return jsonError(`${block.title}. ${block.message}`, 403);
    }

    // $2,000 or more this year: a signed W-9, once. No second ID check.
    if (await needsW9(userId.toLowerCase(), amount, verification)) return json(W9_REQUIRED, 403);

    let backendStatus: WithdrawalStatus | undefined;
    if (API_BASE) {
      const res = await fetch(`${API_BASE}/owner/${userId}/withdraw`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, draftId, amount, method }),
      });

      if (!res.ok) {
        const message = await readErrorMessage(res);
        console.error(`Withdraw API error: ${res.status}`, message);
        logger.error(LOG_SOURCES.prizes.WITHDRAWAL_API_FAILED, { actor: userId, context: { status: res.status, message, draftId, amount, method } });
        return jsonError(message || 'Withdraw service error', res.status);
      }

      let payload: unknown = null;
      try {
        payload = await res.json();
      } catch {
        // Backend may return no body; ignore.
      }

      backendStatus = normalizeWithdrawalStatus((payload as Record<string, unknown> | null)?.status);
    }

    const withdrawal = await createWithdrawal(userId, draftId, amount, method, backendStatus ?? 'pending');

    // Track cumulative withdrawals for KYC threshold
    await incrementCumulativeWithdrawals(userId, amount);

    // Audit-log this direct (non-Coinbase) offramp so admin sees ALL cashout
    // attempts in one place. Status maps tightly to backendStatus when it
    // came back from the Go API; falls back to 'tx_pending' on creation.
    const offrampStatus =
      withdrawal.status === 'completed'
        ? 'tx_completed'
        : withdrawal.status === 'failed'
          ? 'tx_failed'
          : 'tx_pending';
    await logDirectWithdrawal({
      userId: userId.toLowerCase(),
      walletAddress: userId,
      amount,
      method: method as 'usdc' | 'bank',
      withdrawalId: withdrawal.id,
      status: offrampStatus,
      draftId,
    });

    return json({ status: withdrawal.status, withdrawal }, 200);
  } catch (err) {
    if (err instanceof ApiError) return jsonError(err.message, err.status);
    console.error('Withdrawal request failed:', err);
    logger.error(LOG_SOURCES.prizes.WITHDRAWAL_API_FAILED, { err, actor: actorId });
    return jsonError('Failed to process withdrawal', 500);
  }
}
