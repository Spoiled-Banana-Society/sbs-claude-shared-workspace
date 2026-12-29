export const dynamic = 'force-dynamic';

import { logExpiry } from '@/lib/errorEvents';
import { assertWalletCanDraft } from '@/lib/draftBlockServer';
import { createPublicClient, http, erc20Abi, type Address, type Hex } from 'viem';
import { FieldValue } from 'firebase-admin/firestore';

import { rateLimit, RATE_LIMITS } from '@/lib/rateLimit';
import { ApiError } from '@/lib/api/errors';
import { json, jsonError, parseBody, requireString } from '@/lib/api/routeUtils';
import { paymentsEnabled } from '@/lib/envGates';
import { getAdminFirestore, isFirestoreConfigured } from '@/lib/firebaseAdmin';
import {
  BASE,
  BASE_RPC_URL,
  BASE_SEPOLIA_USDC_ADDRESS,
  BBB4_ABI,
  BBB4_CONTRACT_ADDRESS,
} from '@/lib/contracts/bbb4';
import {
  getAdminWalletAddress,
  isAdminMintConfigured,
  pullUsdcFromUser,
  reserveTokensToWallet,
  submitUsdcPermit,
} from '@/lib/onchain/adminMint';
import { registerMintedTokens } from '@/lib/onchain/reconcilePasses';
import { writeDraftPassMetadata } from '@/lib/nftCardServer';
import { acquireAdminWalletLock } from '@/lib/onchain/adminWalletLock';
import { recountFromInventory } from '@/lib/passLedger';
import { parsePermitSignature } from '@/lib/onchain/usdcPermit';
import { buildActivityEventDoc, logActivityEvent } from '@/lib/activityEvents';
import { incrementMintPromos, incrementReferralPromos, notifyPassPurchased } from '@/lib/db';
import { runInBackground } from '@/lib/serverBackground';
import { grantPurchaseSpins } from '@/lib/purchases/grantPurchaseSpins';
import { logger } from '@/lib/logger';
import { LOG_SOURCES } from '@/lib/logSources';

// House-eaten instant entries — every row here is real money the house
// fronted for a seat whose $25 collection failed. Reviewed by hand; the
// critical log line below is the alert.
const HOUSE_EATEN_COLLECTION = 'house_eaten_entries';
const WALLET_REGEX = /^0x[0-9a-fA-F]{40}$/;
const ADMIN_WALLET_GAS_FLOOR_WEI = 500_000_000_000_000n; // 0.0005 ETH — card-mint's floor

const publicClient = createPublicClient({ chain: BASE, transport: http(BASE_RPC_URL) });

/**
 * POST /api/purchases/instant-mint — deposit bankroll SEAT-FIRST entry
 * (Richard 2026-07-21: "if they have $25 they're good — seat them no matter
 * what, house eats rare collection failures, alert when it happens").
 *
 * Flips card-mint's order. Card-mint: permit → pull $25 → mint (user waits on
 * three txs). Here:
 *   1. VERIFY the wallet holds ≥ $25 USDC and we hold a payment authorization
 *      (permit signature, or a pre-set allowance for smart accounts).
 *   2. Admin-mint the pass IMMEDIATELY (house fronts it — one tx, ~2s) and
 *      register it with the Go engine. Respond. The client then runs the
 *      normal, untouched join flow — user is seated with a REAL pass.
 *   3. Collect the $25 in the BACKGROUND via the authorization. On failure
 *      (balance moved in the window, permit-hostile wallet): the pass stands,
 *      the house eats the $25 — recorded in `house_eaten_entries` + critical
 *      `payment.instant_seat.house_ate` log (admin Logs badge picks it up).
 *
 * Money-truth invariant: the `pass_purchased` activity event (which drives ALL
 * admin revenue) is only written AFTER the $25 verifiably lands. A house-eaten
 * entry never inflates revenue — it writes the house-eat record instead.
 *
 * ⚠️ KEEP IN SYNC with card-mint/route.ts's permit/allowance/transfer
 * machinery — this is deliberately a parallel implementation so the live
 * card-mint path stays byte-for-byte untouched (same convention as
 * bookkeepPaidMint / creditCardDeposit).
 *
 * Quantity is HARD-PINNED to 1: this route exists for one-tap entry, and a
 * bounded blast radius ($25/failure) is what makes house-eats acceptable.
 */
export async function POST(req: Request) {
  if (process.env.NEXT_PUBLIC_DEPOSIT_ENABLED !== 'true') {
    return jsonError('Not found', 404);
  }
  if (!paymentsEnabled()) {
    return jsonError('Not available in this environment', 403);
  }
  if (!isAdminMintConfigured()) {
    return jsonError('Admin mint not configured (BBB4_OWNER_PRIVATE_KEY missing)', 503);
  }

  const rateLimited = rateLimit(req, RATE_LIMITS.purchases);
  if (rateLimited) return rateLimited;

  // Stage timings for every purchase, persisted as a server breadcrumb —
  // 7/22 both live instant-seat purchases stalled ~50s between register and
  // respond (users waited the exact delay seat-first exists to remove) and
  // Vercel keeps no log history, so the route must record its own timeline.
  const t0 = Date.now();
  const stages: Record<string, number> = {};
  const mark = (stage: string) => { stages[stage] = Date.now() - t0; };
  const persistTimings = (event: string, payload: Record<string, unknown>) => {
    if (!isFirestoreConfigured()) return;
    runInBackground(`instant-mint.timings.${event}`, getAdminFirestore().collection('v2_debug_events').add({
      tag: 'payment',
      event,
      payload,
      clientTs: Date.now(),
      serverTs: new Date().toISOString(),
      expireAt: logExpiry(),
      sessionId: 'server-instant-mint',
      wallet: '',
      path: '/api/purchases/instant-mint',
      ua: 'server',
      ...payload.wallet ? { wallet: payload.wallet } : {},
    }));
  };

  try {
    const body = await parseBody(req);
    const userId = requireString(body.userId, 'userId').toLowerCase();
    // Admin drafting block — no buying passes / funding for drafts either.
    await assertWalletCanDraft(userId);
    if (!WALLET_REGEX.test(userId)) {
      return jsonError('userId must be a wallet address', 400);
    }

    const deadlineRaw = body.deadline;
    const deadlineNum =
      typeof deadlineRaw === 'number' ? deadlineRaw
      : typeof deadlineRaw === 'string' ? Number(deadlineRaw)
      : NaN;
    if (!Number.isFinite(deadlineNum)) {
      return jsonError('deadline must be a unix timestamp (seconds)', 400);
    }
    if (deadlineNum < Math.floor(Date.now() / 1000)) {
      return jsonError('deadline has already passed', 400);
    }
    const deadline = BigInt(Math.floor(deadlineNum));

    // Permit optional — smart accounts (EIP-7702) set an on-chain allowance
    // instead and send the '0x' sentinel, exactly like card-mint.
    const signatureStr = typeof body.signature === 'string' ? body.signature : '';
    const hasPermitSig = signatureStr.length > 0 && signatureStr !== '0x';
    const signature = (signatureStr.startsWith('0x') ? signatureStr : `0x${signatureStr}`) as Hex;
    let parsedSig: { v: number; r: Hex; s: Hex } | null = null;
    if (hasPermitSig) {
      try {
        parsedSig = parsePermitSignature(signature);
      } catch (err) {
        return jsonError(`invalid signature: ${(err as Error).message}`, 400);
      }
    }

    const adminWallet = getAdminWalletAddress();
    if (!adminWallet) {
      return jsonError('Admin wallet address unavailable', 503);
    }
    const owner = userId as Address;

    mark('parsed');
    const adminEthBalance = await publicClient.getBalance({ address: adminWallet });
    mark('gas_check');
    if (adminEthBalance < ADMIN_WALLET_GAS_FLOOR_WEI) {
      logger.error('instant-mint.admin_wallet_low_balance', {
        adminWallet, balanceWei: adminEthBalance.toString(),
      });
      return jsonError(
        'Purchases are temporarily paused for maintenance. Your funds are safe — please try again in a few minutes.',
        503,
      );
    }

    const [tokenPriceUsdc, mintIsActive, userUsdcBalance, currentAllowance] = await Promise.all([
      publicClient.readContract({
        address: BBB4_CONTRACT_ADDRESS, abi: BBB4_ABI, functionName: 'TOKEN_PRICE_USDC',
      }) as Promise<bigint>,
      publicClient.readContract({
        address: BBB4_CONTRACT_ADDRESS, abi: BBB4_ABI, functionName: 'mintIsActive',
      }),
      publicClient.readContract({
        address: BASE_SEPOLIA_USDC_ADDRESS, abi: erc20Abi, functionName: 'balanceOf', args: [owner],
      }) as Promise<bigint>,
      publicClient.readContract({
        address: BASE_SEPOLIA_USDC_ADDRESS, abi: erc20Abi, functionName: 'allowance', args: [owner, adminWallet],
      }) as Promise<bigint>,
    ]);

    if (!mintIsActive) {
      return jsonError('Mint is not active on the BBB4 contract', 400);
    }
    const value = tokenPriceUsdc; // quantity pinned to 1

    // One-tap entries: the client may sign the permit for MORE than this
    // purchase (a standing cap, lib/deposits ONE_TAP_ALLOWANCE_USD) so later
    // entries skip signing. The on-chain permit call must carry the EXACT
    // signed amount or USDC rejects the signature; only `value` is pulled.
    let permitAmount = value;
    if (typeof body.permitValue === 'string' || typeof body.permitValue === 'number') {
      try {
        permitAmount = BigInt(String(body.permitValue));
      } catch {
        return jsonError('permitValue must be an integer USDC amount (6 decimals)', 400);
      }
      if (permitAmount < value) {
        return jsonError('permitValue is below the purchase price', 400);
      }
    }

    // THE gate: $25 in the wallet + an authorization we can collect with.
    // Past this point the user gets seated NO MATTER WHAT happens to the money.
    if (userUsdcBalance < value) {
      return jsonError('Balance too low — add funds and try again. You were NOT charged.', 402);
    }
    if (!parsedSig && currentAllowance < value) {
      return jsonError('Payment authorization missing — please try again. You were NOT charged.', 400);
    }
    mark('contract_reads');

    // Front the pass NOW (house money, one tx) and register it so the join
    // that follows this response can consume it immediately.
    const releaseAdminLock = await acquireAdminWalletLock('instant-mint');
    mark('lock');
    let mintResult: { txHash: Hex; tokenIds: string[] };
    try {
      mintResult = await reserveTokensToWallet({ to: userId, count: 1 });
    } catch (err) {
      // Nothing fronted, nothing charged — clean failure, user stays put.
      logger.error('instant-mint.front_mint_failed', { userId, err: (err as Error).message });
      await releaseAdminLock();
      return jsonError('Could not get your pass — please try again. You were NOT charged.', 500);
    }
    mark('mint');

    try {
      await registerMintedTokens(userId, mintResult.tokenIds, 'paid');
    } catch (e) {
      // Pass minted but engine registration failed — the join would bounce.
      // Surface retryable error; the token sits in the wallet and the standard
      // reconcile sweep registers it, so nothing is lost.
      logger.error('instant-mint.register_failed', { userId, tokenIds: mintResult.tokenIds, err: (e as Error).message });
    }
    mark('register');
    // BONUS ZONE stamp MUST land before the response: the join that follows it
    // locks the zone entry immediately, while the pass_purchased row is only
    // written after USDC collection (seconds later). Unstamped + no purchase
    // row = 'no_purchase_record' → the fill pays nothing (AkFF, fast-draft-765,
    // 8/23 — every instant seat since Banana Zone launch hit this). Stamped
    // eligible here; the background block re-stamps excluded if the purchase
    // turns out to earn First Purchase spins or the collection fails.
    try {
      const { stampPurchasedTokens } = await import('@/lib/bonusZone');
      await stampPurchasedTokens({
        tokenIds: mintResult.tokenIds.map(String),
        wallet: userId,
        excluded: false,
        reason: 'instant_seat',
      });
    } catch (stampErr) {
      logger.warn('instant-mint.bonus_zone_stamp_failed', { userId, err: (stampErr as Error).message });
    }
    mark('zone_stamp');
    runInBackground('instant-mint.pass-metadata', writeDraftPassMetadata(mintResult.tokenIds));

    // Do NOT await the counter recount: the Go engine is the join's real gate
    // and it knows the pass as of `register` above, the client ignores the
    // returned count (it bumps optimistically), and collection re-recounts
    // anyway. 7/22 this await hung ~50s on both live purchases (Firestore
    // slow from the Vercel side) and held the seat hostage — the one thing
    // seat-first exists to prevent.
    runInBackground('instant-mint.recount', recountFromInventory(userId).then((counts) => {
      persistTimings('instant_mint_recount_done', {
        wallet: userId, ms: Date.now() - t0, draftPasses: counts.draftPasses,
      });
    }));

    // ── Respond NOW; the user's join starts immediately. ──────────────────
    // Collection + bookkeeping continue below via waitUntil.
    runInBackground('instant-mint.collect', (async () => {
      const collectStartMs = Date.now() - t0;
      let permitTxHash: Hex | 'skipped' = 'skipped';
      let transferTxHash: Hex | undefined;
      let collected = false;
      let lastErr = '';

      // Two attempts: a transient RPC blip shouldn't cost the house $25.
      for (let attempt = 1; attempt <= 2 && !collected; attempt++) {
        try {
          const readAllowance = () =>
            publicClient.readContract({
              address: BASE_SEPOLIA_USDC_ADDRESS, abi: erc20Abi, functionName: 'allowance', args: [owner, adminWallet],
            }) as Promise<bigint>;

          if ((await readAllowance()) < value && parsedSig) {
            permitTxHash = await submitUsdcPermit({
              owner, spender: adminWallet, value: permitAmount, deadline,
              v: parsedSig.v, r: parsedSig.r, s: parsedSig.s,
            });
          }
          // Ride out replica lag like card-mint 1b.
          let confirmed = await readAllowance();
          for (let i = 0; confirmed < value && i < 4; i++) {
            await new Promise((r) => setTimeout(r, 600));
            confirmed = await readAllowance();
          }
          if (confirmed < value) throw new Error('allowance never reached price');

          transferTxHash = await pullUsdcFromUser({ owner, to: BBB4_CONTRACT_ADDRESS, amount: value });
          collected = true;
        } catch (err) {
          lastErr = (err as Error).message;
          logger.warn('instant-mint.collect_attempt_failed', { userId, attempt, err: lastErr });
          if (attempt < 2) await new Promise((r) => setTimeout(r, 3000));
        }
      }

      if (collected) {
        // Money landed → NOW write the revenue-driving purchase event + promos,
        // mirroring card-mint 3b-onward (minus registration, already done —
        // re-registering post-join would resurrect a consumed pass).
        try {
          const activityInput = {
            type: 'pass_purchased' as const,
            userId,
            walletAddress: userId,
            paymentMethod: 'usdc' as const,
            quantity: 1,
            tokenIds: mintResult.tokenIds,
            txHash: mintResult.txHash,
            metadata: {
              source: 'usdc_permit',
              via: 'instant_seat',
              permitDeadline: Number(deadline),
              permitTxHash,
              transferTxHash,
              totalPrice: Number(value) / 1_000_000,
              currency: 'USDC',
            },
          };
          const activityDoc = await buildActivityEventDoc(activityInput);
          await recountFromInventory(userId, activityDoc);
        } catch (recErr) {
          logger.warn('instant-mint.recount_failed', { userId, err: (recErr as Error).message });
        }
        await notifyPassPurchased(userId, 1, mintResult.txHash).catch(() => {});
        if (isFirestoreConfigured()) {
          const promoAwards = await incrementMintPromos(userId, 1).catch((e) => {
            logger.warn('instant-mint.promo_increment_failed', { userId, err: (e as Error).message });
            return null;
          });
          // First Purchase promo purchases are excluded from the Banana Zone
          // (Richard 8/22) — the pre-respond stamp said eligible, correct it.
          if (promoAwards && promoAwards.firstPurchaseSpinsEarned > 0) {
            const { stampPurchasedTokens } = await import('@/lib/bonusZone');
            await stampPurchasedTokens({
              tokenIds: mintResult.tokenIds.map(String),
              wallet: userId,
              excluded: true,
              reason: 'first_purchase',
            }).catch((e) => logger.warn('instant-mint.bonus_zone_restamp_failed', { userId, err: (e as Error).message }));
          }
          await incrementReferralPromos(userId, 1).catch((e) =>
            logger.warn('instant-mint.referral_increment_failed', { userId, err: (e as Error).message }));
          // One free Bonus Spin per paid pass. This route does its OWN paid-mint
          // bookkeeping (4th copy — bookkeepPaidMint / card-mint / creditCardDeposit
          // are the others, KEEP IN SYNC) and was the one path missing the grant:
          // user Ready's $25 balance entry got no spin (caught live 7/27).
          await grantPurchaseSpins(userId, 1);
        }
        logger.info(LOG_SOURCES.payment.PURCHASE_COMPLETED, {
          userId, quantity: 1, paymentMethod: 'usdc', via: 'instant_seat',
          txHash: mintResult.txHash, transferTxHash, valueUsdc: Number(value) / 1_000_000,
        });
      } else {
        // HOUSE EATS IT. Seat + pass stand; record the loss + fire the alert
        // (payment.* error level = critical feed + admin Logs badge).
        logger.error('payment.instant_seat.house_ate', {
          userId, valueUsdc: Number(value) / 1_000_000,
          tokenIds: mintResult.tokenIds, mintTxHash: mintResult.txHash,
          permitTxHash, error: lastErr,
        });
        if (isFirestoreConfigured()) {
          try {
            await getAdminFirestore().collection(HOUSE_EATEN_COLLECTION).add({
              userId,
              valueUsdc: Number(value) / 1_000_000,
              tokenIds: mintResult.tokenIds,
              mintTxHash: mintResult.txHash,
              permitTxHash,
              error: lastErr,
              createdAt: FieldValue.serverTimestamp(),
              resolved: false,
            });
          } catch (recordErr) {
            logger.error('instant-mint.house_ate_record_failed', { userId, err: (recordErr as Error).message });
          }
        }
        // Money never landed → the pre-respond zone stamp overstated: this is
        // a granted pass now, not a purchase. Flip it excluded.
        try {
          const { stampPurchasedTokens } = await import('@/lib/bonusZone');
          await stampPurchasedTokens({
            tokenIds: mintResult.tokenIds.map(String),
            wallet: userId,
            excluded: true,
            reason: 'instant_seat_house_ate',
          });
        } catch (stampErr) {
          logger.warn('instant-mint.bonus_zone_restamp_failed', { userId, err: (stampErr as Error).message });
        }
        // No pass_purchased event → revenue stays truthful. Activity shows a
        // grant-style event so the pass's origin is still traceable in admin.
        await logActivityEvent({
          type: 'pass_granted',
          userId,
          walletAddress: userId,
          paymentMethod: 'free',
          quantity: 1,
          tokenIds: mintResult.tokenIds,
          txHash: mintResult.txHash,
          metadata: { source: 'instant_seat_house_ate', collectError: lastErr },
        }).catch(() => {});
      }
      persistTimings('instant_mint_collect_done', {
        wallet: userId, collected, collectStartMs, collectMs: Date.now() - t0 - collectStartMs,
        permitTxHash, transferTxHash: transferTxHash ?? null,
      });
    })().finally(() => releaseAdminLock()));

    mark('respond');
    persistTimings('instant_mint_timings', { wallet: userId, stages, tokenIds: mintResult.tokenIds });
    return json({
      success: true,
      txHashes: { mint: mintResult.txHash },
      tokenIds: mintResult.tokenIds,
      draftPasses: null,
    });
  } catch (err) {
    if (err instanceof ApiError) return jsonError(err.message, err.status);
    logger.error('instant-mint.route_failed', { err: (err as Error).message });
    return jsonError('Entry failed — please try again. You were NOT charged.', 500);
  }
}
