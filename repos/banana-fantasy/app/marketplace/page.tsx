'use client';

import { promosRetired } from '@/lib/draftTypes';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { getLastPath, isTeamDetailPath } from '@/lib/navHistory';
import { useFundWallet, useSendTransaction, useWallets } from '@privy-io/react-auth';
import { useNotifications } from '@/components/NotificationCenter';
import { ensureBaseNetwork } from '@/lib/ensureBaseNetwork';
import { ActivityTab } from '@/app/components/marketplace/ActivityTab';
import { BuyTab } from '@/app/components/marketplace/BuyTab';
import { SellTab } from '@/app/components/marketplace/SellTab';
import { SweepModal } from '@/app/components/marketplace/SweepModal';
import { WatchlistTab } from '@/app/components/marketplace/WatchlistTab';
import { OffersMadeTab } from '@/app/components/marketplace/OffersMadeTab';
import { useAuth } from '@/hooks/useAuth';
import { logActivity, notifySeller, useActivityHistory, useCollectionNfts, useCollectionStats, useLastSales, useListings, useMyMadeOffers, useMyNftOffers, useMyNfts, useWatchlist } from '@/hooks/useMarketplace';
import { BASE_SEPOLIA, getUsdcBalance } from '@/lib/contracts/bbb4';
import { isDraftingOpen } from '@/lib/draftTypes';
import { reportClientError } from '@/lib/clientErrors';
import { clientLog } from '@/lib/clientLog';
import { friendlyTxError } from '@/lib/marketplace/txErrors';
import { resolveWalletFallback } from '@/lib/marketplace/walletFallback';
import { LOG_SOURCES } from '@/lib/logSources';
import { logger } from '@/lib/logger';
import type { MarketplaceTeam } from '@/lib/opensea';
import type { Address } from 'viem';

type TabKey = 'buy' | 'sell' | 'activity' | 'watchlist' | 'offers';
type ViewFilter = 'listed' | 'all' | 'top' | 'pro' | 'jackpot' | 'hof' | 'passes';
type BuyStep = 'confirm' | 'processing' | 'complete';
type PaymentMethod = 'card' | 'usdc';
type SweepStep = 'confirm' | 'processing' | 'complete';
type SweepStatus = 'pending' | 'processing' | 'done' | 'failed';
type SuccessType = 'buy' | 'sell' | 'list';
type CardFlowStep = 'idle' | 'funding' | 'waiting' | 'buying';

export default function MarketplacePage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { isLoggedIn, walletAddress, user, setShowLoginModal, isEmbeddedWallet } = useAuth();
  const { addNotification } = useNotifications();
  const { wallets } = useWallets();
  const { sendTransaction } = useSendTransaction();
  const { fundWallet } = useFundWallet();

  const selectedWallet = useMemo(() => {
    if (wallets.length === 0) return null;
    const embedded = wallets.find(w => w.walletClientType === 'privy');
    if (embedded) return embedded;
    if (walletAddress) {
      return wallets.find(wallet => wallet.address.toLowerCase() === walletAddress.toLowerCase()) || wallets[0];
    }
    return wallets[0];
  }, [walletAddress, wallets]);

  // Route transactions by wallet type. Privy's useSendTransaction with
  // sponsor:true is gasless but only works for embedded Privy wallets.
  // External wallets (MetaMask, Coinbase) sign via their own provider
  // and pay their own gas — calling Privy's hook on them throws
  // "No embedded or connected wallet found for address."
  const sendTx = useCallback(async (
    txRequest: { to: `0x${string}`; data?: `0x${string}`; value?: bigint; chainId: number },
    // opts.wallet: mobile external-wallet fallback (see resolveWalletFallback) —
    // callers resolve a signer when useWallets() is empty and pass it here,
    // since this closure's selectedWallet is null in exactly that case.
    opts: { description: string; waitForReceipt?: boolean; wallet?: typeof selectedWallet },
  ): Promise<{ hash: string }> => {
    const activeWallet = opts.wallet ?? selectedWallet;
    if (!activeWallet) throw new Error('No wallet connected');

    if (activeWallet.walletClientType === 'privy') {
      const receipt = await sendTransaction(
        txRequest,
        // Embedded (web2) wallets sign silently — zero-friction buy/sell/offer.
        { sponsor: true, uiOptions: { description: opts.description, showWalletUIs: false } },
      );
      const r = receipt as Record<string, unknown>;
      return { hash: String(r.hash ?? r.transactionHash ?? '') };
    }

    const ethereum = await activeWallet.getEthereumProvider();
    const currentChainHex = (await ethereum.request({ method: 'eth_chainId' })) as string;
    if (parseInt(currentChainHex, 16) !== txRequest.chainId) {
      await activeWallet.switchChain(txRequest.chainId);
    }
    const { ethers } = await import('ethers');
    const provider = new ethers.BrowserProvider(ethereum);
    const signer = await provider.getSigner();
    const tx = await signer.sendTransaction({
      to: txRequest.to,
      data: txRequest.data,
      value: txRequest.value,
    });
    if (opts.waitForReceipt) await tx.wait();
    return { hash: tx.hash };
  }, [selectedWallet, sendTransaction]);

  // Cancel one or many of the user's own offers in a SINGLE transaction (Seaport
  // cancel takes an order array). Powers the My Offers tab's Cancel / Cancel All.
  const handleCancelMadeOffers = useCallback(async (orderHashes: string[]): Promise<boolean> => {
    if (!walletAddress || orderHashes.length === 0) return false;
    try {
      const res = await fetch('/api/marketplace/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderHashes, type: 'offer' }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Cancel failed' }));
        throw new Error(err.error || `Cancel failed: ${res.status}`);
      }
      const tx = await res.json();
      // Mobile external wallet: useWallets() can be empty for a logged-in user
      // (wallet-SDK login never registers with Privy — ticket-2681); recover
      // the signer instead of letting sendTx throw "No wallet connected".
      const activeWallet = selectedWallet
        ?? (!isEmbeddedWallet ? (await resolveWalletFallback(walletAddress, 'cancel_offer')) as unknown as typeof selectedWallet : null);
      await sendTx(
        { to: tx.to as `0x${string}`, data: tx.data as `0x${string}`, chainId: 8453 },
        { description: orderHashes.length > 1 ? `Cancel ${orderHashes.length} offers in one go — fees covered by SBS` : 'Cancel your offer — fees covered by SBS', wallet: activeWallet },
      );
      // Mark each consumed so it stops showing during OpenSea's indexing lag.
      for (const orderHash of orderHashes) {
        void fetch('/api/marketplace/offers/consumed', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orderHash }) }).catch(() => {});
      }
      return true;
    } catch (err) {
      addNotification({ type: 'system', title: 'Cancel failed', message: friendlyTxError(err, 'Could not cancel your offers. Please try again.') });
      return false;
    }
  }, [walletAddress, sendTx, addNotification, selectedWallet, isEmbeddedWallet]);

  const [activeTab, setActiveTab] = useState<TabKey>('sell');
  const [viewFilter, setViewFilter] = useState<ViewFilter>('listed');
  const [hofFilter] = useState(false);
  const [jackpotFilter] = useState(false);
  const [rosterFilter, setRosterFilter] = useState<string[]>([]);
  const [leagueFilter, setLeagueFilter] = useState<number | null>(null);
  const [teamFilter, setTeamFilter] = useState<number | null>(null);

  // Searching by League # / Team # only makes sense across the whole collection
  // — on the "Listed" tab (or JP/HOF/Top) a number search would silently return
  // nothing unless that exact team happens to be listed. So entering a number
  // auto-switches the view to "All Teams" so the result actually shows.
  const searchLeague = useCallback((n: number | null) => {
    setLeagueFilter(n);
    if (n != null) setViewFilter('all');
  }, []);
  const searchTeam = useCallback((n: number | null) => {
    setTeamFilter(n);
    if (n != null) setViewFilter('all');
  }, []);
  const [sortBy, setSortBy] = useState('price-low');
  const [selectedTeam, setSelectedTeam] = useState<MarketplaceTeam | null>(null);
  const [showBuyModal, setShowBuyModal] = useState(false);
  const [showSellModal, setShowSellModal] = useState(false);
  const [showFreePassInfo, setShowFreePassInfo] = useState<'team' | 'pass' | null>(null);
  const [showSuccessModal, setShowSuccessModal] = useState(false);
  const [successType, setSuccessType] = useState<SuccessType>('buy');
  const [listPrice, setListPrice] = useState('');
  // Seconds until the Seaport listing expires. Defaults to 30 days. The
  // 'no expiry' option uses ~100y so OpenSea shows the listing as
  // effectively permanent without us having to special-case zero.
  const [listDurationSeconds, setListDurationSeconds] = useState(30 * 24 * 60 * 60);
  const [buyStep, setBuyStep] = useState<BuyStep>('confirm');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('card');
  const [txError, setTxError] = useState<string | null>(null);
  const [cancelConfirmTeam, setCancelConfirmTeam] = useState<MarketplaceTeam | null>(null);
  const [cardFlowStep, setCardFlowStep] = useState<CardFlowStep>('idle');
  const [sweepMode, setSweepMode] = useState(false);
  const [sweepSelected, setSweepSelected] = useState<Set<string>>(new Set());
  const [showSweepModal, setShowSweepModal] = useState(false);
  const [sweepStep, setSweepStep] = useState<SweepStep>('confirm');
  const [sweepProgress, setSweepProgress] = useState<Record<string, SweepStatus>>({});
  const [sweepPaymentMethod, setSweepPaymentMethod] = useState<PaymentMethod>('card');
  const [cancellingTokenId, setCancellingTokenId] = useState<string | null>(null);
  const cancelledRef = useRef(false);

  // Restore the tab + view from the URL ONCE on load, so a refresh/hard-refresh
  // keeps you on the same page instead of bouncing to the default.
  const didInitFromUrl = useRef(false);
  useEffect(() => {
    if (didInitFromUrl.current) return;
    didInitFromUrl.current = true;
    const tabParam = searchParams?.get('tab');
    if (tabParam === 'buy' || tabParam === 'sell' || tabParam === 'activity' || tabParam === 'watchlist' || tabParam === 'offers') setActiveTab(tabParam);
    const viewParam = searchParams?.get('view');
    if (viewParam === 'listed' || viewParam === 'all' || viewParam === 'top' || viewParam === 'pro' || viewParam === 'jackpot' || viewParam === 'hof' || viewParam === 'passes') setViewFilter(viewParam);
  }, [searchParams]);

  // Persist the current tab + view to the URL so a reload restores them.
  useEffect(() => {
    if (!didInitFromUrl.current) return;
    const params = new URLSearchParams(Array.from(searchParams?.entries() ?? []));
    params.set('tab', activeTab);
    params.set('view', viewFilter);
    router.replace(`/marketplace?${params.toString()}`, { scroll: false });
    // searchParams intentionally omitted — only re-sync when tab/view change,
    // else the router.replace below would re-fire this effect in a loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, viewFilter]);

  // Live wheel-won JP/HOF passes in filling rounds — appear in Buy views the
  // moment the wheel mints them, listed or not. Plain fetch, scalar-free deps
  // (Rule #0). 5s poll (same cadence as the drafting page queue poll) so the
  // "In draft lobby — X/10" count is live and a fill delists within seconds.
  const [wheelPasses, setWheelPasses] = useState<MarketplaceTeam[]>([]);
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      fetch('/api/marketplace/wheel-passes')
        .then(r => (r.ok ? r.json() : null))
        .then(d => { if (!cancelled && d?.passes) setWheelPasses(d.passes); })
        .catch(() => {});
    };
    load();
    const id = setInterval(load, 5_000);
    return () => { cancelled = true; clearInterval(id); };
  }, []);

  // Keep an OPEN buy modal's wheel-pass lobby count live: each 5s poll grafts
  // the fresh X/10 onto selectedTeam (functional update — no extra deps).
  useEffect(() => {
    setSelectedTeam(prev => {
      if (!prev?.fillingWheelLevel) return prev;
      const wp = wheelPasses.find(p => p.tokenId === prev.tokenId);
      if (!wp || wp.lobbyCount === prev.lobbyCount) return prev;
      return { ...prev, lobbyCount: wp.lobbyCount };
    });
  }, [wheelPasses]);

  // Live tab counts (drafted teams / Jackpot / HOF) from the backend index.
  const [marketplaceStats, setMarketplaceStats] = useState<{ all?: number; pro?: number; jackpot?: number; hof?: number } | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    fetch('/api/marketplace/stats')
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (!cancelled && d) setMarketplaceStats({ all: d.teams, pro: d.pro, jackpot: d.jackpot, hof: d.hof }); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    cancelledRef.current = false;
    return () => {
      cancelledRef.current = true;
    };
  }, []);

  // Bail out of a card buy that's stuck waiting on MoonPay funds (user backed
  // out) — stops the funds-polling loop and closes the modal.
  const cancelBuy = useCallback(() => {
    cancelledRef.current = true;
    setCardFlowStep('idle');
    setBuyStep('confirm');
    setShowBuyModal(false);
  }, []);

  const { data: collectionStats, isLoading: statsLoading } = useCollectionStats();

  const sortMap: Record<string, { sort: string; direction: string }> = {
    'price-low': { sort: 'price', direction: 'asc' },
    'price-high': { sort: 'price', direction: 'desc' },
    rank: { sort: 'price', direction: 'asc' },
    points: { sort: 'price', direction: 'desc' },
    playoffs: { sort: 'price', direction: 'desc' },
  };
  const currentSort = sortMap[sortBy] || sortMap['price-low'];

  const { data: listings, isLoading: listingsLoading, hasMore, loadMore, refetch: refetchListings } = useListings(currentSort.sort, currentSort.direction);
  // Jackpot/HOF are too rare to surface in a paged browse, so for those filters
  // we ask the server to scan the whole collection by level and return the full
  // set. Other views stay paged.
  const collectionLevel = viewFilter === 'jackpot' ? 'jackpot' : viewFilter === 'hof' ? 'hof' : null;
  const { data: allNfts, isLoading: allNftsLoading, hasMore: allNftsHasMore, loadMore: loadMoreAllNfts } = useCollectionNfts(50, collectionLevel, leagueFilter, teamFilter);
  const { data: myNfts, isLoading: myNftsLoading, refetch: refetchMyNfts, patchListing: patchMyNftListing } = useMyNfts(isLoggedIn ? walletAddress : null);
  const [activityScope, setActivityScope] = useState<'mine' | 'all'>('mine');
  const { activities, isLoading: activityLoading, hasMore: activityHasMore, loadMore: loadMoreActivity, refetch: refetchActivity } = useActivityHistory(isLoggedIn ? walletAddress : null, activityScope);
  const { allOffers: myNftOffers, isLoading: myNftOffersLoading } = useMyNftOffers(isLoggedIn ? walletAddress : null, myNfts);
  const { watchlist, watchlistSet, toggle: toggleWatchlist } = useWatchlist(isLoggedIn ? walletAddress : null);
  const myMadeOffers = useMyMadeOffers(isLoggedIn ? walletAddress : null);

  const enrichedListings = useMemo(() => {
    if (!walletAddress || !user) return listings;
    return listings.map(team => team.ownerAddress?.toLowerCase() === walletAddress.toLowerCase()
      ? { ...team, owner: user.username || team.owner, ownerPfp: user.profilePicture || team.ownerPfp }
      : team);
  }, [listings, walletAddress, user]);

  const baseTeams = useMemo(() => {
    // A League # filter is backend-sourced (allNfts = that league's teams). On
    // the Listed tab it must still mean "listed", so intersect with active
    // listings (orderHash present) — otherwise it leaked unlisted league teams
    // into Listed. On the other tabs it shows the whole league.
    // A Team # or League # filter is backend-sourced (allNfts = just those
    // teams). On the Listed tab it must still mean "listed", so intersect with
    // active listings; on other tabs show the filtered set as-is.
    if (teamFilter != null || leagueFilter != null) return viewFilter === 'listed' ? allNfts.filter(team => !!team.orderHash) : allNfts;
    // Wheel passes merge into browse views; a LISTED copy (price/orderHash)
    // always wins over the queue-sourced one — but the queue copy carries the
    // LIVE lobby count (5s poll), so graft that onto the listed copy too.
    const withWheel = (teams: MarketplaceTeam[]) => {
      const byId = new Map(wheelPasses.map(p => [p.tokenId, p]));
      const merged = teams.map(t => {
        const wp = byId.get(t.tokenId);
        return wp ? { ...t, fillingWheelLevel: t.fillingWheelLevel ?? wp.fillingWheelLevel, lobbyCount: wp.lobbyCount } : t;
      });
      const have = new Set(teams.map(t => t.tokenId));
      return merged.concat(wheelPasses.filter(p => !have.has(p.tokenId)));
    };
    // 'pro' reuses the fast paged full collection (like 'all') and filters out
    // JP/HOF client-side — no heavy per-level scan (Pro is 1200+ teams).
    if (viewFilter === 'passes') return withWheel(enrichedListings);
    if (viewFilter === 'all') return withWheel(allNfts.concat(enrichedListings.filter(l => !allNfts.some(n => n.tokenId === l.tokenId))));
    if (viewFilter === 'pro') return allNfts;
    if (viewFilter === 'jackpot' || viewFilter === 'hof' || viewFilter === 'top') return withWheel(enrichedListings.concat(allNfts.filter(team => !team.orderHash)));
    return enrichedListings;
  }, [viewFilter, enrichedListings, allNfts, leagueFilter, teamFilter, wheelPasses]);

  // Closed list of valid filter chips: every roster slot seen across the
  // currently visible team set + bare team codes. Restricts the chip
  // search so users can't type something that doesn't exist.
  const rosterFilterOptions = useMemo(() => {
    const set = new Set<string>();
    baseTeams.forEach(team => {
      team.roster.forEach(slot => {
        if (slot) set.add(slot);
        const code = slot.split(' ')[0];
        if (code) set.add(code);
      });
    });
    return [...set].sort();
  }, [baseTeams]);

  const filteredTeams = useMemo(() => baseTeams.filter(team => {
    // Marketplace shows drafted TEAMS only — hide undrafted passes (no roster).
    // A pass gains a roster once drafted, at which point it shows up as a team.
    // EXCEPTION: an actively-LISTED pass (orderHash) is intentionally for sale —
    // a wheel-won JP/HOF pass sellable while its draft fills. The server only
    // lets wheel passes list, so "listed + no roster" is always a valid wheel
    // pass that buyers must be able to see and purchase.
    if (team.roster.length === 0 && !team.orderHash && !team.fillingWheelLevel) return false;
    // Passes (anything without a drafted roster — wheel JP/HOF passes mid-fill,
    // listed passes) live ONLY in the Passes tab. Every other view (Listed, All,
    // Pro, Jackpot, HOF, Top) shows drafted TEAMS only. A pass becomes a team
    // (gets a roster) when its draft fills, and then it shows in the tier views.
    const isPass = team.roster.length === 0;
    if (viewFilter === 'passes') {
      if (!isPass) return false;
    } else if (isPass) {
      return false;
    }
    const isJp = team.isJackpot || team.fillingWheelLevel === 'jackpot';
    const isHof = team.isHof || team.fillingWheelLevel === 'hof';
    if (viewFilter === 'jackpot' && !isJp) return false;
    if (viewFilter === 'hof' && !isHof) return false;
    if (viewFilter === 'pro' && (isJp || isHof)) return false;
    // Top Teams = only teams with real accrued points. Pre-season every team has
    // 0/undefined points, so this empties Top Teams until games start (an
    // undefined `points` must also be excluded — `undefined <= 0` is false).
    if (viewFilter === 'top' && !(team.points > 0)) return false;
    if (viewFilter === 'listed' || viewFilter === 'all') {
      if (hofFilter && !team.isHof) return false;
      if (jackpotFilter && !team.isJackpot) return false;
    }

    // AND across chips: every chip must match either the team #/name or
    // a roster slot. Numeric chips (#292) match the tokenId/name; text
    // chips like "KC QB" match against roster slots (case + space insensitive).
    if (rosterFilter.length > 0) {
      const allMatch = rosterFilter.every(raw => {
        const query = raw.trim().replace(/^#/, '');
        if (/^\d+$/.test(query)) {
          return team.tokenId === query || team.name.includes(query);
        }
        const normalized = query.toUpperCase().replace(/\s+/g, '');
        const matchesName = team.name.toUpperCase().replace(/\s+/g, '').includes(normalized);
        const hasRosterMatch = team.roster.some(slot => slot.toUpperCase().replace(/\s+/g, '').includes(normalized));
        return matchesName || hasRosterMatch;
      });
      if (!allMatch) return false;
    }
    return true;
  }).sort((a, b) => {
    if (viewFilter === 'top') return b.points - a.points;
    switch (sortBy) {
      case 'price-low': return (a.price || 9999) - (b.price || 9999);
      case 'price-high': return (b.price || 0) - (a.price || 0);
      case 'rank': return (a.rank || 9999) - (b.rank || 9999);
      case 'points': return b.points - a.points;
      case 'playoffs': return b.playoffOdds - a.playoffOdds;
      default: return 0;
    }
  }), [baseTeams, viewFilter, hofFilter, jackpotFilter, rosterFilter, sortBy]);

  const deduplicatedTeams = useMemo(() => {
    const seen = new Set<string>();
    return filteredTeams.filter(team => {
      if (seen.has(team.tokenId)) return false;
      seen.add(team.tokenId);
      return true;
    });
  }, [filteredTeams]);

  const displayedTokenIds = useMemo(() => deduplicatedTeams.map(team => team.tokenId), [deduplicatedTeams]);
  const lastSales = useLastSales(displayedTokenIds);
  const sweepTeams = useMemo(() => deduplicatedTeams.filter(team => sweepSelected.has(team.tokenId) && team.price != null), [deduplicatedTeams, sweepSelected]);
  const sweepTotal = useMemo(() => sweepTeams.reduce((sum, team) => sum + (team.price || 0), 0), [sweepTeams]);
  const leaderboardTeams = useMemo(() => [...enrichedListings].filter(team => team.price !== null).sort((a, b) => (b.price || 0) - (a.price || 0)).slice(0, 5), [enrichedListings]);

  const requireLogin = useCallback((callback: () => void) => {
    if (!isLoggedIn) {
      setShowLoginModal(true);
      return;
    }
    callback();
  }, [isLoggedIn, setShowLoginModal]);

  const handleShare = useCallback((team: { name: string; tokenId: string; price?: number | null }, event?: React.MouseEvent) => {
    if (event) {
      event.stopPropagation();
      event.preventDefault();
    }
    const url = `${window.location.origin}/marketplace/${team.tokenId}`;
    const text = `Check out ${team.name}${team.price ? ` - $${team.price.toFixed(2)}` : ''} on SBS Marketplace`;
    window.open(`https://x.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`, '_blank');
  }, []);

  const openBuyModal = useCallback((team: MarketplaceTeam) => {
    requireLogin(() => {
      setSelectedTeam(team);
      setBuyStep('confirm');
      setTxError(null);
      setShowBuyModal(true);
    });
  }, [requireLogin]);

  // Scroll-position memory: open a team from anywhere in the grid, and pressing
  // "Back to Marketplace" returns you to the exact spot you were scrolled to —
  // but arriving fresh (nav menu, or coming back after leaving) starts at the top.
  // We stash scrollY on card-open; the detail page's Back button "arms" the
  // restore, so only an explicit return restores (see [tokenId]/page.tsx).
  const navigateToTeam = useCallback((tokenId: string, suffix = '') => {
    try { sessionStorage.setItem('mkt:scrollY', String(window.scrollY)); } catch { /* ignore */ }
    router.push(`/marketplace/${tokenId}${suffix}`);
  }, [router]);

  useEffect(() => {
    // Restore scroll ONLY when we arrived from a team page (works for the in-page
    // "Back to Marketplace" link, the browser back arrow, and the swipe gesture
    // alike). Arriving from anywhere else → start at the top.
    const cameFromTeam = isTeamDetailPath(getLastPath());
    if (!cameFromTeam) {
      try { sessionStorage.removeItem('mkt:scrollY'); } catch { /* ignore */ }
      return;
    }
    let y = 0;
    try { y = Number(sessionStorage.getItem('mkt:scrollY') || '0'); sessionStorage.removeItem('mkt:scrollY'); } catch { /* ignore */ }
    if (y > 0) {
      // Cards paint instantly from the in-memory cache on back, so the page has
      // its height — restore after a couple frames so layout has settled.
      requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo(0, y)));
    }
  }, []);

  const openSellModal = useCallback((team: MarketplaceTeam) => {
    setSelectedTeam(team);
    setListPrice('');
    setTxError(null);
    setShowSellModal(true);
  }, []);

  const toggleSweepSelect = useCallback((tokenId: string) => {
    setSweepSelected(previous => {
      const next = new Set(previous);
      if (next.has(tokenId)) next.delete(tokenId);
      else next.add(tokenId);
      return next;
    });
  }, []);

  const executeBuy = useCallback(async () => {
    if (!selectedTeam?.orderHash || !selectedTeam.protocolAddress || !walletAddress) return;

    // Mobile external wallet: useWallets() can be empty for a logged-in user
    // (wallet-SDK login never registers with Privy — ticket-2681). Recover the
    // signer so the buy doesn't fall into the embedded branch and die at sendTx.
    let activeWallet = selectedWallet;
    if (!activeWallet && !isEmbeddedWallet) {
      activeWallet = (await resolveWalletFallback(walletAddress, 'buy')) as unknown as typeof selectedWallet;
    }

    let txHash: string;
    if (activeWallet && activeWallet.walletClientType !== 'privy') {
      // External wallet (MetaMask, Coinbase, …): gasless relay. One free
      // permit signature; the server pulls the USDC and fulfills the Seaport
      // order with the NFT delivered straight to this wallet. No conduit
      // approval and no ETH needed. The float price rounds UP a cent of
      // headroom — the server only pulls the exact order total.
      const { relayBuyExternal } = await import('@/lib/marketplace/relay');
      const priceUsdcWei = BigInt(Math.ceil((selectedTeam.price || 0) * 1e6)) + 10_000n;
      const receipt = await relayBuyExternal({
        wallet: activeWallet,
        orderHash: selectedTeam.orderHash,
        protocolAddress: selectedTeam.protocolAddress,
        priceWei: priceUsdcWei,
      });
      txHash = receipt.hash;
    } else {
      // USDC-denominated Seaport orders pull the buyer's USDC THROUGH the OpenSea
      // conduit, so the buyer must approve USDC for it before fulfilling. A
      // first-time buyer has zero allowance → the fulfillment reverts. Check the
      // allowance and approve once if it's short.
      const { ethers } = await import('ethers');
      const { USDC_BASE } = await import('@/lib/opensea');
      const OPENSEA_CONDUIT = '0x1e0049783f008a0085193e00003d00cd54003c71';
      const priceUsdcWei = BigInt(Math.ceil((selectedTeam.price || 0) * 1e6));
      const erc20 = new ethers.Interface([
        'function allowance(address owner, address spender) view returns (uint256)',
        'function approve(address spender, uint256 amount) returns (bool)',
      ]);
      const allowanceData = erc20.encodeFunctionData('allowance', [walletAddress, OPENSEA_CONDUIT]);
      const allowanceRes = await fetch(process.env.NEXT_PUBLIC_ALCHEMY_BASE_RPC_URL || 'https://mainnet.base.org', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: USDC_BASE, data: allowanceData }, 'latest'] }),
      });
      const allowanceJson = await allowanceRes.json();
      const currentAllowance = allowanceJson?.result ? BigInt(allowanceJson.result) : 0n;
      if (currentAllowance < priceUsdcWei) {
        const approveData = erc20.encodeFunctionData('approve', [OPENSEA_CONDUIT, (2n ** 256n - 1n)]);
        await sendTx(
          { to: USDC_BASE as `0x${string}`, data: approveData as `0x${string}`, chainId: 8453 },
          { description: 'Approve USDC for your purchase', waitForReceipt: true, wallet: activeWallet },
        );
      }

      const { getFulfillmentTx } = await import('@/lib/marketplace/buy');
      const tx = await getFulfillmentTx(selectedTeam.orderHash, walletAddress, selectedTeam.protocolAddress);
      const receipt = await sendTx(
        { to: tx.to as `0x${string}`, value: BigInt(tx.value), data: tx.data as `0x${string}`, chainId: 8453 },
        { description: 'Purchase NFT — gas fees covered by SBS', wallet: activeWallet },
      );
      txHash = receipt.hash;
    }
    logger.debug('[Marketplace] Buy tx:', txHash);

    if (selectedTeam.ownerAddress) {
      notifySeller({
        sellerWallet: selectedTeam.ownerAddress,
        tokenId: selectedTeam.tokenId,
        teamName: selectedTeam.name,
        price: selectedTeam.price || 0,
        buyerWallet: walletAddress,
        txHash: txHash ? String(txHash) : undefined,
      });
    }

    logActivity({ type: 'buy', walletAddress, tokenId: selectedTeam.tokenId, teamName: selectedTeam.name, price: selectedTeam.price, counterparty: selectedTeam.ownerAddress || null, orderHash: selectedTeam.orderHash || null, txHash: txHash ? String(txHash) : null });
    if (selectedTeam.ownerAddress) {
      logActivity({ type: 'sell', walletAddress: selectedTeam.ownerAddress, tokenId: selectedTeam.tokenId, teamName: selectedTeam.name, price: selectedTeam.price, counterparty: walletAddress, orderHash: selectedTeam.orderHash || null, txHash: txHash ? String(txHash) : null });
    }

    addNotification({
      type: 'purchase_complete',
      title: 'Purchase Complete',
      message: `You bought ${selectedTeam.name} for $${(selectedTeam.price || 0).toFixed(2)}`,
      link: `/marketplace/${selectedTeam.tokenId}`,
    });

    return txHash;
  }, [addNotification, selectedTeam, sendTx, walletAddress, selectedWallet, isEmbeddedWallet]);

  const handleBuy = useCallback(async () => {
    if (!selectedTeam?.orderHash || !selectedTeam.protocolAddress || !walletAddress) return;
    const price = selectedTeam.price || 0;

    // Bought a still-filling wheel pass → move its queue slot to us (server
    // verifies on-chain ownership) so the draft shows on our drafting page.
    const reassignFillingPassIfNeeded = async () => {
      if (!selectedTeam.fillingWheelLevel || !walletAddress) return;
      try {
        await fetch('/api/queues/reassign-pass', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tokenId: selectedTeam.tokenId, wallet: walletAddress }) });
      } catch { /* best-effort */ }
    };

    // The purchase FULFILLS (consumes) the seller's order — but unlike a cancel,
    // nothing told our listing cache it's dead, so the bought item kept showing
    // "Listed $X" for the buyer. Mark it consumed (keyed by tokenId) + clear it
    // locally so it reads as unlisted immediately.
    const markListingConsumed = async () => {
      try {
        await fetch('/api/marketplace/listings/cancelled', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tokenId: selectedTeam.tokenId, wallet: selectedTeam.ownerAddress || walletAddress }),
        });
      } catch { /* best-effort */ }
      patchMyNftListing(selectedTeam.tokenId, null);
    };

    if (paymentMethod === 'usdc') {
      setBuyStep('processing');
      setTxError(null);
      try {
        const { checkUsdcBalance } = await import('@/lib/marketplace/buy');
        const { sufficient, balance } = await checkUsdcBalance(walletAddress, price);
        if (!sufficient) {
          setTxError(`Insufficient balance. You have $${balance.toFixed(2)} but need $${price.toFixed(2)}.`);
          setBuyStep('confirm');
          return;
        }

        await executeBuy();
        await reassignFillingPassIfNeeded();
        await markListingConsumed();
        setBuyStep('complete');
        setTimeout(() => {
          setShowBuyModal(false);
          setSuccessType('buy');
          setShowSuccessModal(true);
          refetchListings();
          refetchMyNfts();
          refetchActivity();
        }, 1500);
      } catch (error) {
        console.error('[Marketplace] Buy failed:', error);
        reportClientError({
          source: LOG_SOURCES.marketplace.BUY_EXECUTION_FAILED,
          message: error instanceof Error ? error.message : String(error),
          route: 'marketplace',
          context: { tokenId: selectedTeam.tokenId, orderHash: selectedTeam.orderHash, price, paymentMethod: 'usdc' },
          stack: error instanceof Error ? error.stack : undefined,
        });
        setTxError(friendlyTxError(error, 'Purchase failed. Please try again.'));
        setBuyStep('confirm');
      }
      return;
    }

    setTxError(null);
    cancelledRef.current = false; // fresh attempt — clear any prior cancel
    setCardFlowStep('funding');
    setBuyStep('processing');

    try {
      const result = await fundWallet({
        address: walletAddress,
        options: { chain: BASE_SEPOLIA, amount: String(price), asset: 'USDC', defaultFundingMethod: 'card', card: { preferredProvider: 'moonpay' } },
      });

      if (result.status === 'cancelled') {
        setCardFlowStep('idle');
        setBuyStep('confirm');
        return;
      }

      setCardFlowStep('waiting');
      const requiredUsdc = BigInt(Math.ceil(price * 1e6));
      const startTime = Date.now();
      let polledBalance = BigInt(0);
      while (!cancelledRef.current && Date.now() - startTime < 300_000) {
        polledBalance = await getUsdcBalance(walletAddress as Address);
        if (polledBalance >= requiredUsdc) break;
        await new Promise(resolve => setTimeout(resolve, 3000));
      }
      if (cancelledRef.current) return;
      if (polledBalance < requiredUsdc) {
        reportClientError({
          source: LOG_SOURCES.marketplace.BUY_BALANCE_POLL_TIMEOUT,
          message: `USDC balance did not arrive within 300s (have ${polledBalance}, need ${requiredUsdc})`,
          route: 'marketplace',
          context: { tokenId: selectedTeam.tokenId, orderHash: selectedTeam.orderHash, price, polledBalance: String(polledBalance), requiredUsdc: String(requiredUsdc) },
        });
      }

      setCardFlowStep('buying');
      await executeBuy();
      await reassignFillingPassIfNeeded();
      await markListingConsumed();
      setBuyStep('complete');
      setCardFlowStep('idle');
      setTimeout(() => {
        setShowBuyModal(false);
        setSuccessType('buy');
        setShowSuccessModal(true);
        refetchListings();
        refetchMyNfts();
        refetchActivity();
      }, 1500);
    } catch (error) {
      console.error('[Marketplace] Card buy failed:', error);
      reportClientError({
        source: LOG_SOURCES.marketplace.BUY_CARD_FUNDING_FAILED,
        message: error instanceof Error ? error.message : String(error),
        route: 'marketplace',
        context: { tokenId: selectedTeam.tokenId, orderHash: selectedTeam.orderHash, price, paymentMethod: 'card', cardFlowStep },
        stack: error instanceof Error ? error.stack : undefined,
      });
      setTxError(friendlyTxError(error, 'Payment failed. Please try again.'));
      setBuyStep('confirm');
      setCardFlowStep('idle');
    }
  }, [executeBuy, fundWallet, paymentMethod, refetchActivity, refetchListings, refetchMyNfts, patchMyNftListing, selectedTeam, walletAddress, cardFlowStep]);

  const handleList = useCallback(async () => {
    if (!selectedTeam || !walletAddress || !listPrice) return;
    setTxError(null);

    // A free pass can't be listed until it's drafted into a real team — but a
    // drafted free team (hasBackendRecord) and a wheel-won pass that's still in a
    // FILLING lobby ARE sellable. Mirror SellTab.canSellTeam + the server guard,
    // otherwise the modal SellTab opened for those bounces back here and never lists.
    if (
      selectedTeam.passType === 'free' &&
      isDraftingOpen() &&
      !selectedTeam.fillingWheelLevel &&
      selectedTeam.hasBackendRecord !== true
    ) {
      setShowSellModal(false);
      setShowFreePassInfo('team');
      return;
    }

    try {
      const { createListing } = await import('@/lib/marketplace/sell');
      const { ethers } = await import('ethers');
      const { BBB4_CONTRACT } = await import('@/lib/opensea');

      // Mobile external wallet: useWallets() can be empty for a logged-in user
      // (wallet-SDK login never registers with Privy — ticket-2681). Recover
      // the signer before giving up — same fallback the mint flow uses.
      let activeWallet = selectedWallet;
      if (!activeWallet && !isEmbeddedWallet && walletAddress) {
        activeWallet = (await resolveWalletFallback(walletAddress, 'list')) as unknown as typeof selectedWallet;
      }
      if (!activeWallet) throw new Error('We couldn’t reach your wallet. Open your wallet app and approve the connection, then try again.');
      const ethereum = await activeWallet.getEthereumProvider();
      const baseNet = await ensureBaseNetwork(ethereum);
      if (!baseNet.ok) throw new Error(baseNet.message ?? 'Please switch your wallet to the Base network to continue.');

      const provider = new ethers.BrowserProvider(ethereum);
      const signer = await provider.getSigner();
      const signerAddress = await signer.getAddress();

      const OPENSEA_CONDUIT = '0x1e0049783f008a0085193e00003d00cd54003c71';
      const iface = new ethers.Interface([
        'function isApprovedForAll(address owner, address operator) view returns (bool)',
        'function setApprovalForAll(address operator, bool approved)',
      ]);
      const checkData = iface.encodeFunctionData('isApprovedForAll', [signerAddress, OPENSEA_CONDUIT]);
      const checkRes = await fetch(process.env.NEXT_PUBLIC_ALCHEMY_BASE_RPC_URL || 'https://mainnet.base.org', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: BBB4_CONTRACT, data: checkData }, 'latest'] }),
      });
      const checkResult = await checkRes.json();
      const isApproved = checkResult?.result && parseInt(checkResult.result, 16) === 1;

      if (!isApproved) {
        if (activeWallet.walletClientType !== 'privy') {
          // External wallet: we pay the gas — fund the exact shortfall
          // before the approval tx (can't be signature-relayed on ERC-721).
          const { topUpGasIfNeeded } = await import('@/lib/marketplace/relay');
          await topUpGasIfNeeded('approve-nft');
        }
        const approvalData = iface.encodeFunctionData('setApprovalForAll', [OPENSEA_CONDUIT, true]);
        const receipt = await sendTx(
          { to: BBB4_CONTRACT as `0x${string}`, data: approvalData as `0x${string}`, chainId: 8453 },
          { description: 'Approve marketplace to list your NFTs', waitForReceipt: true, wallet: activeWallet },
        );
        logger.debug('[Marketplace] Approval tx:', receipt.hash);
      }

      const result = await createListing(selectedTeam.tokenId, parseFloat(listPrice), signerAddress, provider, listDurationSeconds);
      logger.debug('[Marketplace] Listed with orderHash:', result.orderHash);

      logActivity({ type: 'list', walletAddress: signerAddress, tokenId: selectedTeam.tokenId, teamName: selectedTeam.name, price: parseFloat(listPrice), orderHash: result.orderHash || null });
      addNotification({
        type: 'listing_created',
        title: 'Team Listed',
        message: `${selectedTeam.name} listed for $${parseFloat(listPrice).toFixed(2)}`,
        link: `/marketplace/${selectedTeam.tokenId}`,
      });

      setShowSellModal(false);
      setSuccessType('list');
      setShowSuccessModal(true);
      // Reflect the listing immediately (OpenSea indexing lags a few seconds).
      // Delay the reconciling refetch so a stale OpenSea read can't overwrite
      // the optimistic patch back to the old state before it has indexed.
      if (result.orderHash) patchMyNftListing(selectedTeam.tokenId, { orderHash: result.orderHash, price: parseFloat(listPrice) });
      refetchListings();
      setTimeout(() => refetchMyNfts(), 12000);
      refetchActivity();
    } catch (error) {
      console.error('[Marketplace] List failed:', error);
      reportClientError({
        source: LOG_SOURCES.marketplace.LIST_APPROVAL_TX_FAILED,
        message: error instanceof Error ? error.message : String(error),
        route: 'marketplace',
        context: { tokenId: selectedTeam.tokenId, listPrice, listDurationSeconds },
        stack: error instanceof Error ? error.stack : undefined,
      });
      setTxError(friendlyTxError(error, 'Couldn’t create the listing. Please try again.'));
    }
  }, [addNotification, listPrice, listDurationSeconds, patchMyNftListing, refetchActivity, refetchListings, refetchMyNfts, selectedTeam, selectedWallet, sendTx, walletAddress, isEmbeddedWallet]);

  const executeCancel = useCallback(async (team: MarketplaceTeam) => {
    if (!team.orderHash || !walletAddress) return;
    setCancellingTokenId(team.tokenId);
    setTxError(null);

    try {
      const response = await fetch('/api/marketplace/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderHash: team.orderHash }),
      });
      if (!response.ok) {
        const errorData = await response.json().catch(() => ({ error: 'Failed to prepare cancel transaction' }));
        throw new Error(errorData.error || `Cancel failed: ${response.status}`);
      }

      const tx = await response.json();
      // Mobile external wallet: recover the signer when useWallets() is empty
      // (wallet-SDK login never registers with Privy — ticket-2681).
      let activeWallet = selectedWallet;
      if (!activeWallet && !isEmbeddedWallet) {
        activeWallet = (await resolveWalletFallback(walletAddress, 'cancel')) as unknown as typeof selectedWallet;
      }
      if (activeWallet && activeWallet.walletClientType !== 'privy') {
        // External wallet: Seaport cancel must come from the lister, so we
        // pay the gas by funding the exact shortfall first.
        const { topUpGasIfNeeded } = await import('@/lib/marketplace/relay');
        await topUpGasIfNeeded('cancel');
      }
      // Wait for the on-chain receipt before claiming success — a non-owner's
      // cancel (or a stale order) reverts, and without waiting the UI would
      // falsely log/show "cancelled" and refetch a still-active listing.
      await sendTx(
        { to: tx.to as `0x${string}`, data: tx.data as `0x${string}`, chainId: 8453 },
        { description: 'Cancel your listing', waitForReceipt: true, wallet: activeWallet },
      );

      logger.debug('[Marketplace] Cancelled listing for token:', team.tokenId);
      logActivity({ type: 'cancel', walletAddress, tokenId: team.tokenId, teamName: team.name, price: team.price, orderHash: team.orderHash || null });
      // Tell the listing cache it's delisted so every page reflects it instantly.
      void fetch('/api/marketplace/listings/cancelled', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tokenId: team.tokenId, wallet: walletAddress }),
      }).catch(() => {});
      // Reflect the delist immediately, and delay the reconciling refetch so a
      // stale OpenSea read (still showing it listed) can't overwrite the patch.
      patchMyNftListing(team.tokenId, null);
      refetchListings();
      setTimeout(() => refetchMyNfts(), 12000);
      refetchActivity();
    } catch (error) {
      console.error('[Marketplace] Cancel failed:', error);
      reportClientError({
        source: LOG_SOURCES.marketplace.CANCEL_TX_FAILED,
        message: error instanceof Error ? error.message : String(error),
        route: 'marketplace',
        context: { tokenId: team.tokenId, orderHash: team.orderHash },
        stack: error instanceof Error ? error.stack : undefined,
      });
      setTxError(friendlyTxError(error, 'Couldn’t cancel the listing. Please try again.'));
    } finally {
      setCancellingTokenId(null);
      setCancelConfirmTeam(null);
    }
  }, [patchMyNftListing, refetchActivity, refetchListings, refetchMyNfts, sendTx, walletAddress, selectedWallet, isEmbeddedWallet]);

  const executeSweep = useCallback(async () => {
    if (sweepTeams.length === 0 || !walletAddress) return;

    setSweepStep('processing');
    const progress: Record<string, SweepStatus> = {};
    sweepTeams.forEach(team => { progress[team.tokenId] = 'pending'; });
    setSweepProgress({ ...progress });

    if (sweepPaymentMethod === 'card') {
      try {
        const result = await fundWallet({
          address: walletAddress,
          options: { chain: BASE_SEPOLIA, amount: String(sweepTotal), asset: 'USDC', defaultFundingMethod: 'card', card: { preferredProvider: 'moonpay' } },
        });
        if (result.status === 'cancelled') {
          setSweepStep('confirm');
          return;
        }
        const requiredUsdc = BigInt(Math.ceil(sweepTotal * 1e6));
        const startTime = Date.now();
        while (!cancelledRef.current && Date.now() - startTime < 300_000) {
          const balance = await getUsdcBalance(walletAddress as Address);
          if (balance >= requiredUsdc) break;
          await new Promise(resolve => setTimeout(resolve, 3000));
        }
        if (cancelledRef.current) return;
        // Funding poll ended — confirm the USDC actually arrived before buying.
        // Otherwise every buy below would fail on-chain and the user would just
        // see "N/N failed" with no hint that card funding timed out.
        const fundedBalance = await getUsdcBalance(walletAddress as Address);
        if (fundedBalance < requiredUsdc) {
          setTxError("Your card payment hasn't arrived yet. The USDC may still be on the way — check your balance in a minute and run the sweep again.");
          reportClientError({
            source: LOG_SOURCES.marketplace.SWEEP_FUND_FAILED,
            message: 'Sweep card funding poll timed out before USDC arrived',
            route: 'marketplace',
            actor: walletAddress,
            context: { sweepTotal, requiredUsdc: requiredUsdc.toString(), fundedBalance: fundedBalance.toString() },
          });
          setSweepStep('confirm');
          return;
        }
      } catch (error) {
        console.error('[Sweep] Fund failed:', error);
        // Money in flight (card funding for a multi-buy). Critical.
        reportClientError({
          source: LOG_SOURCES.marketplace.SWEEP_FUND_FAILED,
          message: error instanceof Error ? error.message : String(error),
          route: 'marketplace',
          actor: walletAddress,
          context: { sweepTotal, sweepPaymentMethod },
        });
        setSweepStep('confirm');
        return;
      }
    } else {
      try {
        const { checkUsdcBalance } = await import('@/lib/marketplace/buy');
        const { sufficient, balance } = await checkUsdcBalance(walletAddress, sweepTotal);
        if (!sufficient) {
          setTxError(`Insufficient balance. You have $${balance.toFixed(2)} but need $${sweepTotal.toFixed(2)}.`);
          setSweepStep('confirm');
          return;
        }
      } catch (error) {
        reportClientError({
          source: LOG_SOURCES.marketplace.SWEEP_BALANCE_CHECK_FAILED,
          message: error instanceof Error ? error.message : String(error),
          route: 'marketplace',
          actor: walletAddress,
          context: { sweepTotal },
        });
        setSweepStep('confirm');
        return;
      }
    }

    // One-time USDC approval for the Seaport conduit, covering the whole sweep.
    // On a fresh wallet the conduit has zero USDC allowance, so every buy below
    // External wallets sweep through the gasless relay instead: one free
    // permit signature per team, the server pays every drop of gas, and no
    // conduit approval is ever needed.
    // Mobile external wallet: recover the signer when useWallets() is empty
    // (wallet-SDK login never registers with Privy — ticket-2681).
    let sweepWallet = selectedWallet;
    if (!sweepWallet && !isEmbeddedWallet) {
      sweepWallet = (await resolveWalletFallback(walletAddress, 'sweep')) as unknown as typeof selectedWallet;
    }
    const externalWallet = sweepWallet && sweepWallet.walletClientType !== 'privy' ? sweepWallet : null;

    // would revert. Approve max once up front (gas-sponsored + invisible for
    // embedded web2 wallets); after this it never re-prompts.
    if (!externalWallet) {
      try {
        const { ethers } = await import('ethers');
        const { USDC_BASE } = await import('@/lib/opensea');
        const OPENSEA_CONDUIT = '0x1e0049783f008a0085193e00003d00cd54003c71';
        const requiredUsdcWei = BigInt(Math.ceil(sweepTotal * 1e6));
        const erc20 = new ethers.Interface([
          'function allowance(address owner, address spender) view returns (uint256)',
          'function approve(address spender, uint256 amount) returns (bool)',
        ]);
        const allowanceData = erc20.encodeFunctionData('allowance', [walletAddress, OPENSEA_CONDUIT]);
        const allowanceRes = await fetch(process.env.NEXT_PUBLIC_ALCHEMY_BASE_RPC_URL || 'https://mainnet.base.org', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: USDC_BASE, data: allowanceData }, 'latest'] }),
        });
        const allowanceJson = await allowanceRes.json();
        const currentAllowance = allowanceJson?.result ? BigInt(allowanceJson.result) : 0n;
        if (currentAllowance < requiredUsdcWei) {
          const approveData = erc20.encodeFunctionData('approve', [OPENSEA_CONDUIT, (2n ** 256n - 1n)]);
          await sendTx(
            { to: USDC_BASE as `0x${string}`, data: approveData as `0x${string}`, chainId: 8453 },
            { description: 'Approve USDC for your purchases', waitForReceipt: true },
          );
        }
      } catch (approveError) {
        setTxError(friendlyTxError(approveError, 'Could not approve USDC for the purchase. Please try again.'));
        setSweepStep('confirm');
        return;
      }
    }

    const { getFulfillmentTx } = await import('@/lib/marketplace/buy');
    const { relayBuyExternal } = await import('@/lib/marketplace/relay');
    for (const team of sweepTeams) {
      progress[team.tokenId] = 'processing';
      setSweepProgress({ ...progress });

      try {
        if (!team.orderHash || !team.protocolAddress) throw new Error('Missing order data');
        let txHash: string;
        if (externalWallet) {
          const priceWei = BigInt(Math.ceil((team.price || 0) * 1e6)) + 10_000n;
          const receipt = await relayBuyExternal({
            wallet: externalWallet,
            orderHash: team.orderHash,
            protocolAddress: team.protocolAddress,
            priceWei,
          });
          txHash = receipt.hash;
        } else {
          const tx = await getFulfillmentTx(team.orderHash, walletAddress, team.protocolAddress);
          const receipt = await sendTx(
            { to: tx.to as `0x${string}`, value: BigInt(tx.value), data: tx.data as `0x${string}`, chainId: 8453 },
            { description: `Purchase ${team.name}` },
          );
          txHash = receipt.hash;
        }

        if (team.ownerAddress) {
          notifySeller({ sellerWallet: team.ownerAddress, tokenId: team.tokenId, teamName: team.name, price: team.price || 0, buyerWallet: walletAddress, txHash: txHash ? String(txHash) : undefined });
        }
        logActivity({ type: 'buy', walletAddress, tokenId: team.tokenId, teamName: team.name, price: team.price, counterparty: team.ownerAddress || null, orderHash: team.orderHash || null, txHash: txHash ? String(txHash) : null });
        if (team.ownerAddress) {
          logActivity({ type: 'sell', walletAddress: team.ownerAddress, tokenId: team.tokenId, teamName: team.name, price: team.price, counterparty: walletAddress, orderHash: team.orderHash || null, txHash: txHash ? String(txHash) : null });
        }

        progress[team.tokenId] = 'done';
      } catch (error) {
        console.error(`[Sweep] Failed ${team.tokenId}:`, error);
        clientLog('marketplace#', 'sweep_team_failed', {
          tokenId: team.tokenId,
          reason: error instanceof Error ? error.message : String(error),
        });
        progress[team.tokenId] = 'failed';
      }
      setSweepProgress({ ...progress });
    }

    const failedTokenIds = sweepTeams.filter(team => progress[team.tokenId] === 'failed').map(team => team.tokenId);
    if (failedTokenIds.length > 0) {
      reportClientError({
        source: LOG_SOURCES.marketplace.SWEEP_TEAM_BUY_FAILED,
        message: `Sweep completed with ${failedTokenIds.length}/${sweepTeams.length} team buys failed`,
        route: 'marketplace',
        actor: walletAddress,
        context: { failedTokenIds, totalTeams: sweepTeams.length, sweepPaymentMethod, sweepTotal },
      });
    }

    setSweepStep('complete');
    refetchListings();
    refetchMyNfts();
    refetchActivity();
  }, [fundWallet, refetchActivity, refetchListings, refetchMyNfts, sendTx, sweepPaymentMethod, sweepTeams, sweepTotal, walletAddress, selectedWallet, isEmbeddedWallet]);

  const handleCancel = useCallback((team: MarketplaceTeam | null) => setCancelConfirmTeam(team), []);

  return (
    <div className="w-full px-4 sm:px-8 lg:px-12 py-8">
      <Header
        activeTab={activeTab}
        watchlistCount={watchlist.length}
        onChangeTab={(tab) => {
          if (tab === 'buy') {
            setActiveTab(tab);
            return;
          }
          requireLogin(() => setActiveTab(tab));
        }}
      />

      {activeTab === 'buy' && (
        <BuyTab
          collectionStats={collectionStats}
          statsLoading={statsLoading}
          viewFilter={viewFilter}
          rosterFilter={rosterFilter}
          rosterFilterOptions={rosterFilterOptions}
          sortBy={sortBy}
          sweepMode={sweepMode}
          sweepSelected={sweepSelected}
          deduplicatedTeams={deduplicatedTeams}
          listingsLoading={listingsLoading}
          allNftsLoading={allNftsLoading}
          hasMore={hasMore}
          allNftsHasMore={allNftsHasMore}
          watchlistSet={watchlistSet}
          walletAddress={walletAddress}
          myMadeOffers={myMadeOffers}
          lastSales={lastSales}
          leaderboardTeams={leaderboardTeams}
          showBuyModal={showBuyModal}
          selectedTeam={selectedTeam}
          buyStep={buyStep}
          paymentMethod={paymentMethod}
          cardFlowStep={cardFlowStep}
          txError={txError}
          userUsdcBalance={user?.usdcBalance}
          onSetViewFilter={setViewFilter}
          viewCounts={{ ...marketplaceStats, passes: new Set(enrichedListings.filter(t => t.roster.length === 0).map(t => t.tokenId).concat(wheelPasses.map(p => p.tokenId))).size }}
          onSetRosterFilter={setRosterFilter}
          leagueFilter={leagueFilter}
          onSetLeagueFilter={searchLeague}
          teamFilter={teamFilter}
          onSetTeamFilter={searchTeam}
          onSetSortBy={setSortBy}
          onToggleSweepMode={() => requireLogin(() => setSweepMode(previous => {
            if (previous) setSweepSelected(new Set());
            return !previous;
          }))}
          onToggleSweepSelect={toggleSweepSelect}
          onClearSweep={() => setSweepSelected(new Set())}
          onOpenSweepModal={() => {
            setSweepStep('confirm');
            setShowSweepModal(true);
          }}
          onLoadMore={viewFilter === 'listed' ? loadMore : loadMoreAllNfts}
          onToggleWatchlist={(tokenId, price) => requireLogin(() => toggleWatchlist(tokenId, price))}
          onShare={handleShare}
          onOpenBuyModal={openBuyModal}
          onGoToSellTab={() => requireLogin(() => setActiveTab('sell'))}
          onNavigateToTeam={(tokenId) => navigateToTeam(tokenId)}
          onMakeOffer={(tokenId) => navigateToTeam(tokenId, '?offer=true')}
          onCloseBuyModal={() => setShowBuyModal(false)}
          onCancelBuy={cancelBuy}
          onSetPaymentMethod={setPaymentMethod}
          onHandleBuy={handleBuy}
        />
      )}

      {activeTab === 'sell' && (
        <SellTab
          myNfts={myNfts}
          myNftsLoading={myNftsLoading}
          myNftOffers={myNftOffers}
          myNftOffersLoading={myNftOffersLoading}
          collectionStats={collectionStats}
          showSellModal={showSellModal}
          showFreePassInfo={showFreePassInfo}
          showSuccessModal={showSuccessModal}
          successType={successType}
          selectedTeam={selectedTeam}
          listPrice={listPrice}
          listDurationSeconds={listDurationSeconds}
          txError={txError}
          cancelConfirmTeam={cancelConfirmTeam}
          cancellingTokenId={cancellingTokenId}
          onOpenSellModal={openSellModal}
          onCloseSellModal={() => setShowSellModal(false)}
          onSetListPrice={setListPrice}
          onSetListDurationSeconds={setListDurationSeconds}
          onHandleList={handleList}
          onShowFreePassInfo={setShowFreePassInfo}
          onHandleCancel={handleCancel}
          onExecuteCancel={executeCancel}
          onCloseSuccessModal={() => setShowSuccessModal(false)}
        />
      )}

      {activeTab === 'activity' && (
        <ActivityTab
          myNfts={myNfts}
          myNftsLoading={myNftsLoading}
          activities={activities}
          activityLoading={activityLoading}
          activityHasMore={activityHasMore}
          cancellingTokenId={cancellingTokenId}
          onCancel={(team) => setCancelConfirmTeam(team)}
          onLoadMoreActivity={loadMoreActivity}
          activityScope={activityScope}
          onSetActivityScope={setActivityScope}
        />
      )}

      {activeTab === 'offers' && (
        <OffersMadeTab
          walletAddress={isLoggedIn ? walletAddress : null}
          onCancelOffers={handleCancelMadeOffers}
        />
      )}

      {activeTab === 'watchlist' && (
        <WatchlistTab
          watchlist={watchlist}
          watchlistSet={watchlistSet}
          deduplicatedTeams={deduplicatedTeams}
          walletAddress={walletAddress}
          myMadeOffers={myMadeOffers}
          onBrowseTeams={() => setActiveTab('buy')}
          onViewTeam={(tokenId) => navigateToTeam(tokenId)}
          onToggleWatchlist={(tokenId, price) => toggleWatchlist(tokenId, price)}
          onOpenBuyModal={openBuyModal}
          onMakeOffer={(tokenId) => navigateToTeam(tokenId, '?offer=true')}
          onGoToSellTab={() => requireLogin(() => setActiveTab('sell'))}
          onViewAllTeams={() => {
            setViewFilter('all');
            setActiveTab('buy');
          }}
        />
      )}

      {showSuccessModal && successType === 'buy' && selectedTeam && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4" onClick={() => setShowSuccessModal(false)}>
          <div className="bg-bg-secondary border border-bg-tertiary rounded-2xl w-full max-w-sm p-8 text-center" onClick={event => event.stopPropagation()}>
            <div className="w-16 h-16 mx-auto mb-6 bg-success/20 rounded-full flex items-center justify-center">
              <svg className="w-8 h-8 text-success" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <h3 className="text-text-primary font-semibold text-lg mb-2">Purchase Complete!</h3>
            <p className="text-text-secondary text-sm mb-6">
              {selectedTeam.fillingWheelLevel
                ? `${selectedTeam.fillingWheelLevel === 'jackpot' ? 'Jackpot' : 'HOF'} pass transferred — your draft is filling.`
                : 'The team has been transferred to your wallet.'}
            </p>
            {/* A still-filling wheel pass is a draft-in-progress, not a team yet —
                send the buyer to their drafting lobby, not the team page. */}
            <Link
              href={selectedTeam.fillingWheelLevel ? '/drafting' : `/marketplace/${selectedTeam.tokenId}`}
              onClick={() => setShowSuccessModal(false)}
              className="w-full py-3 bg-banana text-black font-semibold rounded-xl hover:brightness-110 transition-all block mb-3"
            >
              {selectedTeam.fillingWheelLevel ? 'View Draft' : 'View Your Team'}
            </Link>
            <button onClick={() => setShowSuccessModal(false)} className="w-full py-3 border border-bg-tertiary text-text-secondary rounded-xl hover:bg-bg-tertiary transition-all text-sm">
              Back to Marketplace
            </button>
          </div>
        </div>
      )}

      <SweepModal
        show={showSweepModal}
        sweepStep={sweepStep}
        sweepTeams={sweepTeams}
        sweepProgress={sweepProgress}
        sweepPaymentMethod={sweepPaymentMethod}
        sweepTotal={sweepTotal}
        txError={txError}
        onClose={() => setShowSweepModal(false)}
        onSetPaymentMethod={setSweepPaymentMethod}
        onExecuteSweep={executeSweep}
        onDone={() => {
          setShowSweepModal(false);
          setSweepMode(false);
          setSweepSelected(new Set());
        }}
      />
    </div>
  );
}

function Header({
  activeTab,
  watchlistCount,
  onChangeTab,
}: {
  activeTab: TabKey;
  watchlistCount: number;
  onChangeTab: (tab: TabKey) => void;
}) {
  return (
    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-8">
      <div>
        <h1 className="text-2xl font-bold text-text-primary mb-2">Marketplace</h1>
        <p className="text-text-secondary text-sm">Buy and Sell teams all season.</p>
        {/* Teams + Exposure — mirrors the Teams/Exposure page headers so the
            three views feel like one section and you can hop back. */}
        <div className={`${promosRetired() ? 'hidden' : 'flex'} items-center gap-2 mt-3`}>
          <Link
            href="/teams"
            className="px-3 py-2 text-sm font-medium text-white/60 hover:text-white border border-white/10 hover:border-white/20 rounded-lg transition-all"
          >
            Teams
          </Link>
          <Link
            href="/exposure"
            className="px-3 py-2 text-sm font-medium text-white/60 hover:text-white border border-white/10 hover:border-white/20 rounded-lg transition-all"
          >
            Exposure
          </Link>
        </div>
      </div>
      {/* Mobile: 2 tabs on top (Buy / Sell), 3 on the second line (My Offers /
          Activity / Watchlist). A 6-col grid makes both rows fill edge to edge
          (top = 2×3 cols, bottom = 3×2 cols). Desktop keeps the inline row. */}
      <div className="flex items-center gap-3 w-full lg:w-auto">
        <div className="grid grid-cols-6 gap-1 bg-bg-secondary p-1 rounded-xl border border-bg-tertiary w-full lg:flex lg:flex-wrap lg:w-auto">
          <TabButton active={activeTab === 'sell'} label="Sell My Teams" onClick={() => onChangeTab('sell')} className="col-span-3" />
          <TabButton active={activeTab === 'buy'} label="Buy Teams" onClick={() => onChangeTab('buy')} className="col-span-3" />
          <TabButton active={activeTab === 'offers'} label="My Offers" onClick={() => onChangeTab('offers')} className="col-span-2" />
          <TabButton active={activeTab === 'activity'} label="Activity" onClick={() => onChangeTab('activity')} className="col-span-2" />
          <button
            onClick={() => onChangeTab('watchlist')}
            className={`col-span-2 lg:col-auto px-2 sm:px-5 py-2 rounded-lg text-sm font-medium whitespace-nowrap transition-colors flex items-center justify-center gap-1.5 ${activeTab === 'watchlist' ? 'bg-banana text-black' : 'text-text-secondary hover:text-text-primary'}`}
          >
            <svg className="w-3.5 h-3.5" fill={activeTab === 'watchlist' ? 'currentColor' : 'none'} viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z" />
            </svg>
            Watchlist
            {watchlistCount > 0 && (
              <span className="text-[10px] bg-error/20 text-error px-1.5 py-0.5 rounded-full font-bold leading-none">{watchlistCount}</span>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

function TabButton({ active, label, onClick, className = '' }: { active: boolean; label: string; onClick: () => void; className?: string }) {
  return (
    <button
      onClick={onClick}
      className={`${className} px-2 sm:px-5 py-2 rounded-lg text-sm font-medium whitespace-nowrap text-center transition-colors ${active ? 'bg-banana text-black' : 'text-text-secondary hover:text-text-primary'}`}
    >
      {label}
    </button>
  );
}
