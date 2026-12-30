'use client';

import React, { useEffect, useMemo, useState, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Badge } from '@/components/ui/Badge';
import { useAuth } from '@/hooks/useAuth';
import { usePrizes, useEligibility } from '@/hooks/usePrizes';
import { useCardWinnings } from '@/hooks/useCardWinnings';
import { WithdrawModal } from '@/components/modals/WithdrawModal';
import { SelfCashOutModal } from '@/components/modals/SelfCashOutModal';
import { VerificationModal } from '@/components/modals/VerificationModal';
import { W9Modal } from '@/components/modals/W9Modal';
import { Modal } from '@/components/ui/Modal';
import { isDraftingOpen } from '@/lib/draftTypes';
import type { PrizeHistoryItem } from '@/types';
import { reportClientError } from '@/lib/clientErrors';
import { LOG_SOURCES } from '@/lib/logSources';
import { isWalletAdmin } from '@/lib/adminAllowlist';
import { hasSeasonStarted } from '@/lib/draftTypes';

export default function PrizesPage() {
  const { isLoggedIn, setShowLoginModal, user, isEmbeddedWallet, refreshBalance } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const prizesQuery = usePrizes({ userId: user?.walletAddress ?? user?.id });
  // Weekly prize money still sitting ON the cards (2026-09-14). Transfer = card → site balance
  // (the Winnings pot below). No KYC on this hop; KYC is on withdraw only.
  const cardWinnings = useCardWinnings({ userId: user?.walletAddress });
  const [transferringCards, setTransferringCards] = useState(false);
  const handleTransferCards = async (tokenIds?: string[]) => {
    if (transferringCards) return;
    setTransferringCards(true);
    setWithdrawSuccess(null);
    try {
      const res = await cardWinnings.transfer(tokenIds);
      await prizesQuery.refresh();
      setWithdrawSuccess(res.total > 0
        ? `Moved $${res.total.toFixed(2)} from ${res.transferred.length} ${res.transferred.length === 1 ? 'team' : 'teams'} into your Winnings. Withdraw below whenever you like.`
        : `✗ Nothing moved${res.skipped[0]?.reason ? ` — ${res.skipped[0].reason}` : ''}.`);
    } catch (err) {
      setWithdrawSuccess(`✗ ${err instanceof Error ? err.message : 'Transfer failed'}`);
    } finally {
      setTransferringCards(false);
    }
  };
  const eligibilityQuery = useEligibility({ userId: user?.walletAddress ?? user?.id });
  const prizes = prizesQuery.prizes;
  const eligibility = eligibilityQuery.data;
  const hasPrizeError = Boolean(prizesQuery.error);
  const availableBalance = prizesQuery.availableBalance;
  const withdrawAll = prizesQuery.withdrawAll;
  const [withdrawModal, setWithdrawModal] = useState<{ isOpen: boolean; prize?: PrizeHistoryItem }>({ isOpen: false });
  const [cashOutModal, setCashOutModal] = useState<{ isOpen: boolean; prize?: PrizeHistoryItem; statusMode?: boolean }>({ isOpen: false });
  const [showVerifyModal, setShowVerifyModal] = useState(false);
  const [showW9, setShowW9] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [withdrawSuccess, setWithdrawSuccess] = useState<string | null>(null);
  // Hide the whole Winnings section until the season starts — no prizes exist
  // pre-season, so it's just a confusing empty $0 card. Auto-shows at kickoff.
  // (Balance stays — team sales / transfers can happen anytime.)
  const showWinnings = hasSeasonStarted();

  // The on-chain USDC sitting in the user's wallet (Privy embedded wallet for
  // web2, their external wallet for web3) — team-sale proceeds, leftover mint
  // credit, AND paid-out prizes (the prize payout pays USDC straight into the
  // wallet). Fetched for BOTH user types now, because we show it as its own
  // "Balance" line rather than folding it into the prize total.
  const [walletUsdc, setWalletUsdc] = useState(0);
  const walletForBalance = user?.walletAddress;
  const [balanceTick, setBalanceTick] = useState(0); // bumped after a cash out so the old balance doesn't linger
  useEffect(() => {
    if (!walletForBalance) { setWalletUsdc(0); return; }
    let cancelled = false;
    fetch(`/api/owner/usdc-balance?wallet=${walletForBalance}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled && d && typeof d.usdc === 'number') setWalletUsdc(d.usdc); })
      .catch(() => { /* best-effort — Winnings still shows */ });
    return () => { cancelled = true; };
  }, [walletForBalance, balanceTick]);

  // Two SEPARATE pots, shown separately (no longer summed into one misleading
  // "available" number):
  //   • Balance  = real money already in the user's wallet — spendable on the
  //                marketplace + cashable now.
  //   • Winnings = prizes won that we're still holding (the prize ledger).
  //                These conceptually live "on the cards" and must be
  //                transferred to the balance before they can be cashed out.
  // NOTE: per-card winnings that follow a card on sale, the listing lock, and
  // the My-Teams per-card transfer button are backend-dependent and ship later
  // (see WINNINGS_CARDS_PAYOUT_SPEC.md). Today winningsAvailable is the user's
  // pending prize ledger, which is $0 until the season produces prizes — so the
  // Winnings section below is dormant until then.
  const balanceUsdc = walletUsdc;
  const winningsAvailable = availableBalance;

  // Surface eligibility-fetch failures to the admin error log. useSWRLike
  // has no onError hook, so we watch the query's error field and report
  // once when it transitions to an error state.
  useEffect(() => {
    const err = eligibilityQuery.error;
    if (!err) return;
    reportClientError({
      source: LOG_SOURCES.prizes.ELIGIBILITY_FETCH_FAILED,
      message: err instanceof Error ? err.message : String(err),
      route: 'prizes',
      context: { userId: user?.walletAddress ?? user?.id },
      stack: err instanceof Error ? err.stack : undefined,
    });
  }, [eligibilityQuery.error, user?.walletAddress, user?.id]);

  // Auto-open status timeline when redirected back from Coinbase
  useEffect(() => {
    if (searchParams?.get('cashout') === 'success') {
      setCashOutModal({ isOpen: true, statusMode: true });
      // Clear the query param so refresh doesn't re-trigger
      router.replace('/winnings');
    }
  }, [searchParams, router]);

  // Admin-only preview: `?previewCashout=<amount>` opens the cash-out module
  // (the Coinbase step-by-step) with a fake balance, so we can review and
  // iterate the tutorial copy without real on-chain funds or a web2 login.
  // Gated to admin wallets — invisible to everyone else.
  useEffect(() => {
    const p = searchParams?.get('previewCashout');
    if (!p) return;
    if (!isWalletAdmin(user?.walletAddress ?? user?.id)) return;
    const amount = Number(p) > 0 ? Number(p) : 50;
    setCashOutModal({
      isOpen: true,
      prize: { id: 'preview', type: 'win', contestName: 'Preview', amount, status: 'pending' } as PrizeHistoryItem,
    });
  }, [searchParams, user?.walletAddress, user?.id]);

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(amount);
  };

  // "Dec 16" (this year) / "Dec 16, 2025" (older) — same style as the withdrawal tracker.
  const niceDate = (iso?: string | null) => {
    if (!iso) return '';
    // A bare date ("2026-12-16") has no time zone — read it as that calendar day, not UTC midnight (which shows a day early in the US).
    const bare = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso));
    const d = bare ? new Date(Number(bare[1]), Number(bare[2]) - 1, Number(bare[3])) : new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
    return d.toLocaleDateString('en-US', d.getFullYear() === new Date().getFullYear() ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
  };
  const formatBalance = (amount: number) => {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  };

  // Transfer ALL pending winnings into the user's balance. Full amount only —
  // a card's winnings move as a whole, so a card is never left partially
  // drained (keeps the "sell a card with its winnings" model honest). Routes
  // through the existing prize-withdraw pipeline: the Safe pays the USDC into
  // the user's wallet (Privy embedded wallet for web2 → becomes their Balance,
  // which they then cash out to bank; external wallet for web3 → done).
  // justVerified: called right after the ID check passes. People took "verified" for "done" and never sent the request
  // (nicksaucer, 2026-12-30), so the last step is asked on the spot; if they skip it, the page says what's left.
  const [askWithdraw, setAskWithdraw] = useState<null | 'button' | 'verified' | 'w9'>(null);
  const withdrawInFlight = useRef(false);   // a ref, not state: a double tap lands before React re-renders and would send two requests
  const askLater = () => {
    if (askWithdraw === 'verified') setWithdrawSuccess(`You're verified! Whenever you're ready, tap Withdraw to request your ${formatBalance(availableBalance)}.`);
    setAskWithdraw(null);
  };
  const handleTransferWinnings = async () => {
    if (!withdrawAll || withdrawing || withdrawInFlight.current) return;
    withdrawInFlight.current = true;
    setAskWithdraw(null);
    setWithdrawing(true);
    setWithdrawSuccess(null);
    try {
      const res = await withdrawAll('usdc');
      const actual = formatBalance(res.totalAmount);
      setWithdrawSuccess(
        `Got it! You requested ${actual}. We send winnings in batches, usually within a few days, and you'll get a notification when yours is sent.`,
      );
    } catch (err) {
      const gate = err && typeof err === 'object' && 'requiresVerification' in err ? (err as { requiresVerification: unknown }).requiresVerification : null;
      if (gate === 'w9') {
        setShowW9(true);   // $2,000+ this year: the tax form, then Withdraw now is asked again
      } else if (gate) {
        setShowVerifyModal(true);
      } else {
        const msg = err instanceof Error ? err.message : 'Transfer failed';
        setWithdrawSuccess(`✗ ${msg}`);
        reportClientError({
          source: LOG_SOURCES.prizes.WITHDRAWAL_API_FAILED,
          message: msg,
          route: 'prizes',
          context: { userId: user?.walletAddress ?? user?.id, availableBalance },
          stack: err instanceof Error ? err.stack : undefined,
        });
      }
    } finally {
      withdrawInFlight.current = false;
      setWithdrawing(false);
    }
  };

  const getStatusBadge = (item: PrizeHistoryItem) => {
    if (item.type === 'withdrawal') {
      // The admin "mark paid" path stores status 'paid' (not in the client type) — without this case a paid
      // withdrawal fell through to the default and showed "Pending" forever (found 2026-12-16).
      if ((item.status as string) === 'paid') return <Badge type="default" className="bg-success/20 text-success border-success/30">Paid</Badge>;
      switch (item.status) {
        case 'completed':
          return <Badge type="default" className="bg-success/20 text-success border-success/30">Completed</Badge>;
        case 'processing':
          return <Badge type="default" className="bg-warning/20 text-warning border-warning/30">Processing</Badge>;
        case 'failed':
          return <Badge type="default" className="bg-error/20 text-error border-error/30">Failed</Badge>;
        default:
          return <Badge type="default">Pending</Badge>;
      }
    }

    switch (item.status) {
      case 'paid':
        return <Badge type="default" className="bg-success/20 text-success border-success/30">Paid</Badge>;
      case 'processing':
        return <Badge type="default" className="bg-warning/20 text-warning border-warning/30">In progress</Badge>;
      case 'forfeited':
        return <Badge type="default" className="bg-error/20 text-error border-error/30">Forfeited</Badge>;
      default:
        // 'pending' means the user has won but hasn't actioned a
        // withdrawal yet. From the user's POV this is "ready to claim",
        // not "pending" (which sounds like waiting on us). Recolored
        // to banana yellow to match the Withdraw all CTA up top.
        return eligibility?.withdrawBlock ? null : <Badge type="default" className="bg-banana/15 text-banana border-banana/30">Ready</Badge>;
    }
  };

  const isEligible = useMemo(() => {
    return Boolean(eligibility?.tier1Verified);
  }, [eligibility?.tier1Verified]);

  if (!isLoggedIn) {
    return (
      <div className="w-full px-4 sm:px-8 lg:px-12 py-8">
        <div className="text-center py-12">
          <div className="text-6xl mb-4">🏆</div>
          <h1 className="text-3xl font-bold text-text-primary mb-4">Wallet</h1>
          <p className="text-text-secondary mb-6">
            Win drafts and your prizes will land here.
          </p>
          <button onClick={() => setShowLoginModal(true)} className="btn-primary">
            Log In to View
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full px-4 sm:px-8 lg:px-12 py-8">
      <div className="max-w-5xl mx-auto">
        <h1 className="text-3xl font-semibold tracking-tight text-text-primary mb-6">Wallet</h1>

        {/* Balance hero — always renders, even at $0. Apple-clean:
            generous padding, soft gradient, big tracked-tight number,
            single primary action. The verification + withdraw state
            adapts inside the same card so the page never looks empty. */}
        {(() => {
          // On fetch error we don't know the balance — never render "$0.00"
          // as if it were fact (a user with real winnings would panic).
          const hasBalance = balanceUsdc >= 0.01;
          // A $0.00 box first was what most people saw here (Boris 2026-12-30): prizes come first, Balance only when it holds something.
          const showBalance = hasBalance || !showWinnings;
          const boxes = (showWinnings ? 1 : 0) + (showWinnings && cardWinnings.total > 0 ? 1 : 0) + (showBalance ? 1 : 0);
          const hasWinnings = !hasPrizeError && winningsAvailable > 0;
          const block = eligibility?.withdrawBlock ?? null;

          return (
            <>
              {/* Two SEPARATE pots — Balance (real money in the wallet) and
                  Winnings (prizes we're holding, on the cards). No longer
                  summed into one misleading "available" number. Winnings is
                  dormant ($0) until the season produces prizes. */}
              <div className={`grid grid-cols-1 gap-3 ${boxes === 3 ? 'sm:grid-cols-3' : boxes === 2 ? 'sm:grid-cols-2' : 'sm:max-w-xl'} mb-3`}>

                {/* ---- On your cards: weekly prizes not yet moved into Winnings ---- */}
                {showWinnings && cardWinnings.total > 0 && (
                <div className="rounded-3xl border border-banana/25 bg-banana/[0.05] p-6 sm:p-8">
                  <p className="text-[13px] font-medium text-text-muted">On your cards</p>
                  <p className="mt-2 text-4xl sm:text-5xl font-semibold tracking-tight text-banana">{formatBalance(cardWinnings.total)}</p>
                  <p className="mt-1 text-[12px] text-text-muted">Prizes sitting on your teams. Move them into Winnings to withdraw.</p>
                  <div className="mt-6 flex items-center gap-3 flex-wrap">
                    <button
                      onClick={() => { void handleTransferCards(); }}
                      disabled={transferringCards}
                      className="inline-flex items-center justify-center px-6 py-3 rounded-full bg-banana hover:brightness-110 active:scale-[0.98] disabled:opacity-60 text-black font-semibold text-sm transition"
                    >
                      {transferringCards ? 'Moving…' : `Transfer all (${cardWinnings.cards.length})`}
                    </button>
                    <p className="text-[11px] text-text-muted">No verification needed for this step</p>
                  </div>
                  <ul className="mt-5 divide-y divide-white/[0.06]">
                    {cardWinnings.cards.map((c) => (
                      <li key={c.tokenId} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                        <div className="min-w-0">
                          <p className="font-semibold text-white truncate">{c.leagueName || `Team #${c.tokenId}`}</p>
                          <p className="text-[11px] text-text-muted">{c.awards.map((a) => (a as { label?: string }).label || `Week ${a.week} · ${a.place === 1 ? '1st' : a.place === 2 ? '2nd' : a.place === 3 ? '3rd' : `${a.place}th`} overall`).join(' · ')}</p>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <span className="font-bold text-banana tabular-nums">{formatBalance(c.onCard)}</span>
                          <button onClick={() => { void handleTransferCards([c.tokenId]); }} disabled={transferringCards} className="text-xs font-bold px-3 py-1.5 rounded-full border border-banana/40 text-banana hover:bg-banana hover:text-black transition disabled:opacity-60">Transfer</button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
                )}

                {/* ---- Winnings (site balance: transferred prizes, ready to withdraw) ---- */}
                {showWinnings && (
                <div className="rounded-3xl border border-white/[0.06] bg-white/[0.02] p-6 sm:p-8">
                  <p className="text-[13px] font-medium text-text-muted">Winnings</p>
                  <p className="mt-2 text-4xl sm:text-5xl font-semibold tracking-tight text-banana">
                    {hasPrizeError ? '—' : formatBalance(winningsAvailable)}
                  </p>
                  <p className="mt-1 text-[12px] text-text-muted">
                    {!hasWinnings ? 'Prizes you win land here' : block ? 'On your account' : 'Ready to withdraw'}
                  </p>

                  <div className="mt-6">
                    {block ? (
                      <div className="rounded-2xl border border-warning/30 bg-warning/[0.07] px-4 py-3.5">
                        <p className="text-sm font-semibold text-text-primary">{block.title}</p>
                        <p className="mt-1 text-[13px] leading-relaxed text-text-secondary">{block.message.split('team@sbsfantasy.com').map((part, i) => (
                          <span key={i}>{i > 0 && <a href={`mailto:team@sbsfantasy.com?subject=${encodeURIComponent(`Withdrawal help: ${user?.username ?? 'my account'}`)}`} className="font-medium text-banana underline underline-offset-2">team@sbsfantasy.com</a>}{part}</span>
                        ))}</p>
                      </div>
                    ) : hasWinnings ? (
                      isEligible ? (
                        <div className="flex items-center gap-3 flex-wrap">
                          <button
                            onClick={() => setAskWithdraw('button')}
                            disabled={withdrawing}
                            className="inline-flex items-center justify-center px-6 py-3 rounded-full bg-banana hover:brightness-110 active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed text-black font-semibold text-sm transition-all"
                          >
                            {withdrawing ? 'Withdrawing…' : 'Withdraw'}
                          </button>
                          <p className="text-[11px] text-text-muted ml-auto text-right">
                            Usually sent within a few days
                          </p>
                        </div>
                      ) : (
                        <div className="flex items-center gap-3 flex-wrap">
                          <button
                            onClick={() => setShowVerifyModal(true)}
                            className="inline-flex items-center justify-center px-6 py-3 rounded-full bg-banana hover:brightness-110 active:scale-[0.98] text-black font-semibold text-sm transition-all"
                          >
                            Verify to withdraw
                          </button>
                          <p className="text-[11px] text-text-muted">One-time check, ~2 min</p>
                        </div>
                      )
                    ) : hasPrizeError ? (
                      <p className="text-sm text-warning">Couldn&apos;t load winnings. Refresh — your money is safe.</p>
                    ) : (
                      <p className="text-sm text-text-muted">When one of your teams wins a prize, move it here from the card to withdraw it.</p>
                    )}
                  </div>
                </div>
                )}

                {/* ---- Balance (money from sold teams): last, and only when there is any ---- */}
                {showBalance && (
                <div className="rounded-3xl border border-white/[0.06] bg-gradient-to-br from-banana/[0.10] via-banana/[0.04] to-transparent p-6 sm:p-8">
                  <p className="text-[13px] font-medium text-text-muted">Balance</p>
                  <p className="mt-2 text-4xl sm:text-5xl font-semibold tracking-tight text-text-primary">
                    {formatBalance(balanceUsdc)}
                  </p>
                  <p className="mt-1 text-[12px] text-text-muted">
                    {isEmbeddedWallet ? 'Money from teams you sold, or money you added' : 'USDC in your connected wallet'}
                  </p>

                  <div className="mt-6">
                    {!isEmbeddedWallet ? (
                      // Web3: their balance IS the USDC in their own MetaMask —
                      // it's already theirs, nothing to "cash out". Only winnings
                      // (held by us) need a withdrawal.
                      <p className="text-sm text-text-muted">
                        Already in your connected wallet — it&apos;s yours to spend or move anytime.
                      </p>
                    ) : hasBalance ? (
                      // Balance is the user's OWN wallet money (team sales,
                      // transferred winnings) — no KYC gate. They can cash it out
                      // or spend it freely. Verification only applies to Winnings.
                      <div className="flex items-center gap-3 flex-wrap">
                        <button
                          onClick={() => setCashOutModal({ isOpen: true })}
                          className="inline-flex items-center justify-center px-6 py-3 rounded-full bg-banana hover:brightness-110 active:scale-[0.98] text-black font-semibold text-sm transition-all"
                        >
                          Cash out
                        </button>
                        <p className="text-[11px] text-text-muted">
                          Goes to your Coinbase account. From there, move it to your bank or PayPal (US).
                        </p>
                      </div>
                    ) : (
                      <p className="text-sm text-text-muted">When you sell a team, the money shows up here.</p>
                    )}
                  </div>

                  {/* What the balance can be used for — web2 only (web3 pays from
                      their wallet directly, so the card-vs-balance framing N/A). */}
                  {isEmbeddedWallet && isDraftingOpen() && (
                    <p className="mt-4 text-[11px] text-text-muted leading-relaxed border-t border-white/[0.06] pt-3">
                      Instead of paying by card, you can use your balance to buy teams in the marketplace or draft passes — a draft pass needs the full $25, so balance only covers one when it&apos;s $25+.
                    </p>
                  )}
                </div>
                )}
              </div>

              {/* Pre-verify nudge / verified pill when nothing is actionable
                  yet, so KYC is already done by the time they win. */}
              {showWinnings && !block && !hasBalance && !hasWinnings && !hasPrizeError && (
                <div className="mb-3">
                  {isEligible ? (
                    <div className="inline-flex items-center gap-2 rounded-full bg-success/10 border border-success/30 px-3 py-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-success" />
                      <span className="text-sm font-medium text-success">Identity verified</span>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setShowVerifyModal(true)}
                      className="inline-flex items-center gap-2 rounded-full border border-warning/40 bg-warning/10 hover:bg-warning/20 active:scale-[0.98] transition-all px-3 py-1.5"
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-warning" />
                      <span className="text-sm font-medium text-warning">
                        Verify your identity once so payouts are instant
                      </span>
                    </button>
                  )}
                </div>
              )}

              {showWinnings && withdrawSuccess && (
                <div className={`mb-3 rounded-xl px-4 py-3 text-xs ${
                  withdrawSuccess.startsWith('✗')
                    ? 'bg-error/10 border border-error/30 text-error'
                    : 'bg-success/10 border border-success/30 text-success'
                }`}>
                  {withdrawSuccess}
                </div>
              )}

              {/* In-flight money lives in its own row below the hero,
                  not competing with the headline number. Coinbase /
                  Robinhood pattern: pending is information, never
                  visual weight. With ETA so users know when it lands. */}
              {/* Withdrawal tracker (Boris 2026-12-17): Requested → Processing → Paid. Only two real states exist
                  (requested, paid), so it has exactly two looks — in progress, or all done — and can never appear
                  stuck halfway. One tracker for everything currently requested; the completed one stays 3 days. */}
              {showWinnings && (() => {
                const day = (iso?: string) => { if (!iso) return ''; const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); };
                const wds = prizes.filter((p) => p.type === 'withdrawal');
                const open = wds.filter((p) => { const st = p.status as string; return st === 'pending' || st === 'approved' || st === 'processing'; });
                const recentPaid = wds.filter((p) => (p.status as string) === 'paid' && !!p.updatedAt && Date.now() - new Date(p.updatedAt).getTime() < 3 * 24 * 3600 * 1000);
                // A message from the team on an open request (e.g. we couldn't reach them for a payout address) — shown first, in the tracker itself.
                const actionNote = open.map((p) => (p as { userNote?: string }).userNote).find((n) => !!n) ?? null;
                const steps = (amount: number, requested: string, paid: string | null) => (
                  <div className="mb-8 rounded-2xl border border-white/[0.06] bg-white/[0.02] px-4 py-4">
                    <p className="text-sm font-medium text-text-primary mb-3">{formatBalance(amount)} withdrawal</p>
                    {!paid && actionNote && (
                      <div className="mb-4 rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-3">
                        <p className="text-sm font-semibold text-warning">Action needed</p>
                        <p className="mt-1 text-[13px] leading-relaxed text-text-primary whitespace-pre-line">{actionNote}</p>
                      </div>
                    )}
                    {[
                      { label: 'Requested', state: 'done', note: requested },
                      { label: 'Processing', state: paid ? 'done' : 'now', note: paid ? '' : 'We send winnings in batches, usually within a few days' },
                      { label: 'Paid', state: paid ? 'done' : 'todo', note: paid ?? '' },
                    ].map((st, i, arr) => (
                      <div key={st.label} className="flex gap-3">
                        <div className="flex flex-col items-center">
                          <span className={`mt-1 w-2.5 h-2.5 rounded-full ${st.state === 'done' ? 'bg-success' : st.state === 'now' ? 'bg-banana animate-pulse' : 'border border-white/25'}`} />
                          {i < arr.length - 1 && <span className={`w-px flex-1 min-h-[14px] my-1 ${st.state === 'done' ? 'bg-success/40' : 'bg-white/10'}`} />}
                        </div>
                        <div className={i < arr.length - 1 ? 'pb-2' : ''}>
                          <p className={`text-sm ${st.state === 'todo' ? 'text-text-muted' : 'text-text-primary'} ${st.state === 'now' ? 'font-semibold' : ''}`}>{st.label}{st.state === 'done' && st.note ? <span className="text-text-muted font-normal"> · {st.note}</span> : null}</p>
                          {st.state === 'now' && st.note && <p className="text-[11px] text-text-muted mt-0.5">{st.note}</p>}
                        </div>
                      </div>
                    ))}
                  </div>
                );
                if (open.length) {
                  const first = open.map((p) => p.createdAt).filter(Boolean).sort()[0];
                  return steps(open.reduce((a, p) => a + p.amount, 0), day(first), null);
                }
                if (recentPaid.length) {
                  const lastPaid = recentPaid.map((p) => p.updatedAt as string).sort().pop() as string;
                  const sameDay = recentPaid.filter((p) => day(p.updatedAt) === day(lastPaid));
                  const first = sameDay.map((p) => p.createdAt).filter(Boolean).sort()[0];
                  return steps(sameDay.reduce((a, p) => a + p.amount, 0), day(first), day(lastPaid));
                }
                return null;
              })()}
            </>
          );
        })()}

      {showWinnings && (
      <section>
        {hasPrizeError && (
          <div className="text-center py-12 rounded-2xl border border-error/20 bg-error/5">
            <p className="text-error font-medium">Unable to load prize activity</p>
            <p className="text-text-muted text-sm mt-1">Please refresh the page to try again.</p>
          </div>
        )}

        {!hasPrizeError && prizes.length > 0 && (() => {
          // Three buckets so users see what they need to do, what's
          // mid-flight, and what's already settled — instead of a single
          // pile labeled "history" that mixed unclaimed wins in.
          // We compare statuses as strings because the actual saved
          // values include 'approved'/'paid'/'denied' set by the admin
          // endpoint, which aren't on the WithdrawalStatus type.
          const isAction = (p: PrizeHistoryItem) => p.type === 'win' && p.status === 'pending';
          const isFinalized = (p: PrizeHistoryItem) => {
            if (p.type === 'win') return p.status === 'paid' || p.status === 'forfeited';
            const s = p.status as string;
            return s === 'completed' || s === 'paid' || s === 'failed' || s === 'denied';
          };
          const actionRequired = prizes.filter(isAction);
          const history = prizes.filter(isFinalized);
          const inProgress = prizes.filter((p) => !isAction(p) && !isFinalized(p));

          // Cleaner row-style cards: less heavy borders, more whitespace,
          // info hierarchy matches Apple-style list rows. The Withdraw all
          // hero is the action surface — these are read-only context.
          const renderCard = (item: PrizeHistoryItem) => (
            <div
              key={`${item.type}-${item.id}`}
              className="rounded-2xl border border-white/[0.06] bg-white/[0.02] hover:bg-white/[0.03] transition-colors"
            >
              <div className="p-4 flex items-center justify-between gap-4">
                <div className="flex items-center gap-3 min-w-0">
                  {/* Plain line icons, no emoji (Boris 2026-12-17). */}
                  <span className={`shrink-0 w-9 h-9 rounded-full flex items-center justify-center ${item.type === 'withdrawal' ? 'bg-white/[0.05] text-text-muted' : 'bg-banana/10 text-banana'}`} aria-hidden="true">
                    {item.type === 'withdrawal' ? (
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M7 17 17 7" /><path d="M8 7h9v9" /></svg>
                    ) : (
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" /><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" /><path d="M4 22h16" /><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" /><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" /><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" /></svg>
                    )}
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-text-primary truncate">
                      {item.type === 'withdrawal'
                        ? ((item.status as string) === 'paid' || item.method !== 'bank' ? 'Withdrawal' : 'Withdrawal to bank')
                        : item.contestName}
                    </p>
                    <p className="text-[11px] text-text-muted mt-0.5">
                      {item.type === 'withdrawal'
                        ? ((item.status as string) === 'paid' && item.updatedAt
                            ? `Paid ${niceDate(item.updatedAt)} · requested ${niceDate(item.createdAt)}`
                            : `Requested ${niceDate(item.createdAt)}`)
                        : item.paidDate
                          ? `Paid ${niceDate(item.paidDate)}`
                          : item.createdAt
                            ? `Won ${niceDate(item.createdAt)}`
                            : ''}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <p className={`text-base font-semibold ${
                    item.type === 'withdrawal' ? 'text-text-primary' : 'text-banana'
                  }`}>
                    {item.type === 'withdrawal' ? `−${formatCurrency(item.amount)}` : formatCurrency(item.amount)}
                  </p>
                  {getStatusBadge(item)}
                </div>
              </div>

              {item.type === 'win' && item.status === 'forfeited' && item.forfeitReason && (
                <div className="px-4 pb-4">
                  <div className="p-3 bg-error/10 border border-error/20 rounded-lg">
                    <p className="text-error text-sm">
                      <strong>Reason:</strong> {item.forfeitReason}
                    </p>
                  </div>
                </div>
              )}

              {item.type === 'win' && item.status === 'processing' && (
                <div className="px-4 pb-4">
                  <div className="p-3 bg-warning/10 border border-warning/20 rounded-lg">
                    <p className="text-warning text-sm">
                      Requested. We send winnings in batches, usually within a few days.
                    </p>
                  </div>
                </div>
              )}

              {item.type === 'withdrawal' && item.status === 'failed' && (
                <div className="px-4 pb-4">
                  <div className="p-3 bg-error/10 border border-error/20 rounded-lg">
                    <p className="text-error text-sm">
                      Withdrawal failed. Please try again or contact support.
                    </p>
                  </div>
                </div>
              )}
            </div>
          );

          return (
            <div className="space-y-6">
              {actionRequired.length > 0 && (
                <div>
                  <h3 className={`text-xs font-semibold text-warning uppercase tracking-wider ${isEligible ? 'mb-3' : 'mb-1'}`}>
                    {eligibility?.withdrawBlock ? 'On your account' : 'Ready to withdraw'}
                  </h3>
                  {!isEligible && (
                    <p className="text-[12px] text-text-muted mb-3">
                      Verify identity above to withdraw.
                    </p>
                  )}
                  <div className="space-y-3">{actionRequired.map(renderCard)}</div>
                </div>
              )}

              {inProgress.length > 0 && (
                <div>
                  <h3 className="text-xs font-semibold text-text-secondary uppercase tracking-wider mb-3">
                    In progress
                  </h3>
                  <div className="space-y-3">{inProgress.map(renderCard)}</div>
                </div>
              )}

              {history.length > 0 && (
                <div>
                  <h3 className="text-xs font-semibold text-text-muted uppercase tracking-wider mb-3">
                    History
                  </h3>
                  <div className="space-y-3">{history.map(renderCard)}</div>
                </div>
              )}
            </div>
          );
        })()}

      </section>
      )}

      <WithdrawModal
        isOpen={withdrawModal.isOpen}
        onClose={() => setWithdrawModal({ isOpen: false })}
        amount={withdrawModal.prize?.amount ?? 0}
        draftId={withdrawModal.prize?.type === 'win' ? withdrawModal.prize.draftId : undefined}
        userId={user?.id}
        walletAddress={user?.walletAddress}
        isEmbeddedWallet={isEmbeddedWallet}
        onWithdraw={prizesQuery.withdraw}
      />

      <SelfCashOutModal
        isOpen={cashOutModal.isOpen}
        onClose={() => setCashOutModal({ isOpen: false })}
        balanceUsdc={cashOutModal.prize?.amount ?? balanceUsdc}
        walletAddress={user?.walletAddress}
        isEmbeddedWallet={isEmbeddedWallet}
        onSent={() => { setBalanceTick((t) => t + 1); void refreshBalance(); }}
        onVerified={() => { eligibilityQuery.mutate(); }}
      />

      <Modal isOpen={askWithdraw !== null && !showVerifyModal} onClose={askLater} size="sm" sheetOnMobile>
        <div className="p-6 text-center">
          {askWithdraw === 'verified' && <p className="mb-2 text-sm font-semibold text-success">You&apos;re verified ✓</p>}
          {askWithdraw === 'w9' && <p className="mb-2 text-sm font-semibold text-success">Tax form done ✓</p>}
          <p className="text-xl font-semibold tracking-tight text-text-primary">Withdraw {formatBalance(availableBalance)}?</p>
          <p className="mt-2 text-sm text-text-muted">We send winnings in batches, usually within a few days.</p>
          <div className="mt-6 flex flex-col gap-2">
            <button type="button" onClick={() => { void handleTransferWinnings(); }} className="w-full rounded-full bg-banana px-6 py-3 text-sm font-semibold text-black transition hover:brightness-110 active:scale-[0.98]">Withdraw now</button>
            <button type="button" onClick={askLater} className="w-full rounded-full px-6 py-3 text-sm font-semibold text-text-muted transition hover:text-text-primary">Later</button>
          </div>
        </div>
      </Modal>

      {showW9 && (
        <W9Modal
          onClose={() => { setShowW9(false); setWithdrawSuccess(`Your ${formatBalance(availableBalance)} is still here. Tap Withdraw whenever you're ready to finish the tax form.`); }}
          onComplete={() => { setShowW9(false); eligibilityQuery.mutate(); setAskWithdraw('w9'); }}
        />
      )}

      {/* Direct entry to KYC from the eligibility CTA at the top of
          the page. Same modal CashOutModal launches inline; sharing it
          here keeps the post-verify refetch behavior consistent. */}
      {showVerifyModal && (user?.walletAddress || user?.id) && (
        <VerificationModal
          isOpen={true}
          onClose={() => { setShowVerifyModal(false); eligibilityQuery.mutate(); }}
          userId={(user?.walletAddress || user?.id) as string}
          instantComplete={showWinnings && availableBalance > 0}
          onComplete={() => {
            setShowVerifyModal(false);
            eligibilityQuery.mutate();
            // The ID window is gone: now ask for the withdrawal it was for.
            if (showWinnings && availableBalance > 0) setAskWithdraw('verified');
          }}
        />
      )}
      </div>
    </div>
  );
}
