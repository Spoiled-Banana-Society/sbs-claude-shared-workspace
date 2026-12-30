'use client';

import { promosRetired } from '@/lib/draftTypes';
import React, { useState, useMemo } from 'react';
import Link from 'next/link';
import { TeamCard } from '@/components/standings/TeamCard';
import { LeagueDetailModal, type ModalTab } from '@/components/standings/LeagueDetailModal';
import { LeaderboardView } from '@/components/standings/LeaderboardView';
import { seasonUiLive } from '@/lib/draftTypes';
import { MultiChipSearch } from '@/components/ui/MultiChipSearch';
import { useAuth } from '@/hooks/useAuth';
import { useLeagues } from '@/hooks/useLeagues';
import { useGameweek } from '@/hooks/useStandings';
import { useTeamNicknames } from '@/hooks/useTeamNicknames';
import { useMyNfts, useNotOwnedLeagues } from '@/hooks/useMarketplace';
import { useFounderTeams } from '@/hooks/useFounderTeams';
import { useCardWinnings } from '@/hooks/useCardWinnings';
import { useTokenStats } from '@/hooks/useTokenStats';
import { useRouter, useSearchParams } from 'next/navigation';
import { usePlayoffEntries } from '@/hooks/usePlayoffs';
import { useLeagueFinish } from '@/hooks/useLeagueFinish';
import { PlayoffPodModal } from '@/components/standings/PlayoffPodModal';
import { HofTrackModal } from '@/components/standings/HofTrackModal';
import { MyPodsModal } from '@/components/standings/MyPodsModal';
import { KfflModal } from '@/components/standings/KfflModal';
import type { League, ContestType } from '@/types';
import type { MarketplaceTeam } from '@/lib/opensea';
import { MyPodsBanner } from '@/components/standings/MyPodsBanner';
import { nextUp, shownWeek, useScoreVersion } from '@/hooks/useScoreVersion';
import { currentWeekNumber, gameweekString, playoffRoundLabel } from '@/lib/season';
import { money } from '@/lib/finals';

type ViewMode = 'myteams' | 'leaderboard';

/**
 * Build a League-shaped object from a marketplace NFT the user owns but did NOT
 * draft (e.g. bought on the marketplace). useLeagues only returns teams the user
 * drafted, so without this a bought team never appears in My Teams even though
 * the wallet owns the NFT. The card renders from this; clicking opens the real
 * league (when leagueId is known) via the same modal.
 */
function nftToSyntheticLeague(n: MarketplaceTeam, id?: string): League {
  return {
    id: id ?? (n.leagueId || `nft-${n.tokenId}`),
    tokenId: n.tokenId,
    // Name bought rows by LEAGUE like drafted rows do ("BBB #1084"), so the
    // league-number search finds both teams; the card shows the token # itself.
    name: n.leagueName || (n.leagueNumber ? `BBB #${n.leagueNumber}` : (n.name || `Team #${n.tokenId}`)),
    contestId: '',
    // A wheel-won JP/HOF pass isn't stamped JP/HOF in its NFT metadata until the
    // draft reveals, so isHof/isJackpot are false while it's filling — fall back to
    // the known wheel level so it shows as HOF/Jackpot (badge, filter, gold art).
    type: (((n.isJackpot && n.isHof) || n.fillingWheelLevel === 'jackhof') ? 'jackhof'
      : (n.isJackpot || n.fillingWheelLevel === 'jackpot') ? 'jackpot'
      : (n.isHof || n.fillingWheelLevel === 'hof') ? 'hof'
      : 'pro') as ContestType,
    // Only treat the NFT's RANK trait as a rank when it's a real 1-10 league
    // position — pre-season it holds the token id (e.g. 8742), not a rank.
    leagueRank: n.rank >= 1 && n.rank <= 10 ? n.rank : 0,
    weeklyRank: 0,
    weeklyScore: n.weeklyAvg || 0,
    seasonScore: n.points || 0,
    status: 'completed',
    roster: (n.roster || []).map((tp, i) => ({
      slot: `${i + 1}`,
      teamPosition: tp,
      weeklyPoints: 0,
      seasonPoints: 0,
    })),
    draftDate: '',
  };
}

export default function StandingsPage() {
  const { isLoggedIn, isLoading: authLoading, user } = useAuth();

  // Marketplace NFTs/listings for the logged-in user, mapped by leagueId so each
  // team card can offer inline List / Cancel with price + time-left.
  const { data: myNfts, isLoading: myNftsLoading, refetch: refetchMyNfts, patchListing: patchMyNftListing } = useMyNfts(user?.walletAddress ?? null);
  // Keyed by TOKEN, not league: a user can own two teams in one league (their
  // drafted team + one bought on the marketplace — vertig0 in #1084, 2026-09-08).
  // Keying by league collapsed both onto one row and painted the bought token
  // onto the drafted row. nftByLeague (per ROW id) is rebuilt below, after merging.
  const nftByToken = useMemo(() => {
    const m = new Map<string, MarketplaceTeam>();
    for (const n of myNfts) m.set(String(n.tokenId), n);
    return m;
  }, [myNfts]);
  // Which of my teams came from a Founder Draft (one batched check).
  const founderTeamIds = useFounderTeams(
    myNfts.map(n => ({ tokenId: n.tokenId, owner: user?.walletAddress ?? null, leagueId: n.leagueId })),
  );

  const leaguesQueryRaw = useLeagues({ userId: user?.id, status: 'completed' });
  // Hide teams with no roster data (incomplete/corrupted drafts)
  const leaguesQuery = useMemo(() => ({
    ...leaguesQueryRaw,
    data: leaguesQueryRaw.data.filter(l => l.roster.length >= 15),
  }), [leaguesQueryRaw]);
  const { data: currentGameweek } = useGameweek();
  // Weekly prize money on this wallet's cards (one small fetch; no polling).
  const heldTokenIds = useMemo(() => (myNfts ?? []).map((n) => String(n.tokenId ?? '')).filter(Boolean), [myNfts]);
  const cardWinnings = useCardWinnings({ userId: user?.walletAddress, heldTokens: heldTokenIds });

  // Live updates: revalidate teams + NFTs when the tab regains focus, so a team
  // drafted elsewhere shows up here without a manual refresh. Ref pattern keeps
  // the listener stable (no fetch-per-render — see CLAUDE.md render-loop rule).
  const refetchMyNftsRef = React.useRef(refetchMyNfts);
  refetchMyNftsRef.current = refetchMyNfts;
  const mutateLeaguesRef = React.useRef(leaguesQueryRaw.mutate);
  mutateLeaguesRef.current = leaguesQueryRaw.mutate;
  React.useEffect(() => {
    const onFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void refetchMyNftsRef.current?.();
      void mutateLeaguesRef.current?.();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => { window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onFocus); };
  }, []);

  const leagues = leaguesQuery.data;

  // Leagues we can already confirm the wallet still owns (it holds the NFT).
  const ownedLeagueIds = useMemo(
    () => new Set(myNfts.filter(n => n.leagueId).map(n => n.leagueId as string)),
    [myNfts],
  );
  // Drafted leagues we can't confirm as owned → may have been sold. Verify these
  // on-chain (sold teams must NOT show in My Teams). We only check the ones not
  // already confirmed owned, so freshly-drafted teams OpenSea hasn't indexed yet
  // are checked too — and kept, because on-chain still says the wallet owns them.
  const candidateLeagueIds = useMemo(
    () => leagues.filter(l => !ownedLeagueIds.has(l.id)).map(l => l.id),
    [leagues, ownedLeagueIds],
  );
  const notOwnedLeagueIds = useNotOwnedLeagues(user?.walletAddress ?? null, candidateLeagueIds);

  // Bought teams come from the marketplace path, not the owner's Go token list, so they carry no
  // rank/score and sometimes no league id (2026-09-15, vertig0). Pull those live from the token records.
  const boughtTokenIds = useMemo(() => {
    const drafted = new Set(leagues.map(l => String(l.tokenId ?? '')).filter(Boolean));
    return myNfts.filter(n => n.hasBackendRecord !== false && !drafted.has(String(n.tokenId))).map(n => String(n.tokenId));
  }, [leagues, myNfts]);
  const boughtStats = useTokenStats(boughtTokenIds);

  // Teams to show = teams the user drafted + teams they own but didn't draft
  // (bought on the marketplace), minus any drafted team they've since sold.
  const finish = useLeagueFinish(currentWeekNumber() >= 15);
  const mergedLeagues = useMemo(() => {
    const draftedIds = new Set(leagues.map(l => l.id));
    const draftedTokenIds = new Set(leagues.map(l => String(l.tokenId ?? '')).filter(Boolean));
    // Drafted rows whose token can't be matched on-chain (no tokenId, or a synthetic
    // `special-...` engine id): fall back to the old league-level skip for their league,
    // otherwise the same team shows twice (2026-09-08: 26 special-seat dups for vertig0).
    const unmatchableLeagues = new Set(leagues.filter(l => !l.tokenId || !/^\d+$/.test(String(l.tokenId))).map(l => l.id));
    const extra: League[] = [];
    for (const n of myNfts) {
      // ONLY drafted teams belong on My Teams — NEVER undrafted draft passes.
      // A pass has no backend roster record (hasBackendRecord === false); a
      // drafted team has one (true/undefined). Without this we listed all 600+
      // owned passes as "Draft Pass #N" cards. (Wheel-won JP/HOF passes that are
      // mid-fill are the one exception — they're effectively teams.)
      if (n.hasBackendRecord === false && n.fillingWheelLevel == null) continue;
      const tok = String(n.tokenId);
      if (draftedTokenIds.has(tok)) continue; // this exact team is already a drafted row
      const inDraftedLeague = !!n.leagueId && draftedIds.has(n.leagueId);
      if (inDraftedLeague && (draftedTokenIds.size === 0 || unmatchableLeagues.has(n.leagueId!))) continue; // can't tell it apart from the drafted team: old league-level skip
      // A 2nd team in a league the user also drafted gets its OWN row + unique id.
      const st = boughtStats.get(tok);
      const realLeagueId = n.leagueId || st?.leagueId || null;
      const synthId = inDraftedLeague ? `${n.leagueId}::${tok}` : (realLeagueId || `nft-${tok}`);
      const row = nftToSyntheticLeague({ ...n, leagueId: realLeagueId, leagueName: n.leagueName || st?.leagueName || undefined }, synthId);
      if (st) {
        // Live numbers from the scorer-stamped token record (same fields the drafted rows get from Go).
        row.leagueRank = st.leagueRank >= 1 && st.leagueRank <= 10 ? st.leagueRank : 0;
        row.weeklyRank = st.weeklyRank;
        row.weeklyScore = st.weeklyScore;
        row.seasonScore = st.seasonScore;
      }
      extra.push(row);
    }
    const base = extra.length ? [...leagues, ...extra] : leagues;
    // After Week 14 the league place and points are final: show those, not the engine's, which keep moving through the playoffs.
    const settled = finish ? base.map(l => { const p = finish.get(String(l.tokenId ?? '')); return p ? { ...l, leagueRank: p.place, seasonScore: p.points } : l; }) : base;
    return notOwnedLeagueIds.size ? settled.filter(l => !notOwnedLeagueIds.has(l.id)) : settled;
  }, [leagues, myNfts, notOwnedLeagueIds, boughtStats, finish]);

  // Row id -> that row's OWN NFT (drafted rows by their tokenId, bought rows by
  // theirs) — never "some NFT in this league".
  const nftByLeague = useMemo(() => {
    const m = new Map<string, MarketplaceTeam>();
    const byLeagueFallback = new Map<string, MarketplaceTeam>();
    for (const n of myNfts) if (n.leagueId && !byLeagueFallback.has(n.leagueId)) byLeagueFallback.set(n.leagueId, n);
    for (const l of mergedLeagues) {
      const own = l.tokenId ? nftByToken.get(String(l.tokenId)) : undefined;
      const fb = byLeagueFallback.get(l.id);
      if (own) m.set(l.id, own); else if (fb) m.set(l.id, fb);
    }
    return m;
  }, [mergedLeagues, myNfts, nftByToken]);

  const { nicknames, setNickname } = useTeamNicknames();

  // Playoffs (2026-12-15): which of this owner's teams advanced. `playoffs.ready` stays false until the server
  // confirms playoffs exist and the list loaded, so a slow/failed load can never show a live team as eliminated.
  const playoffs = usePlayoffEntries(user?.walletAddress, heldTokenIds, !myNftsLoading);
  const sv = useScoreVersion(); const roundWeek = shownWeek(sv, currentWeekNumber()); const roundFinal = sv.final;
  const playoffFor = React.useCallback((l: League) => {
    if (!playoffs.ready) return undefined;
    const e = playoffs.find(nftByLeague.get(l.id)?.tokenId ?? l.tokenId, l.id);
    if (!e || !e.alive || e.stage === 'out') return { kind: 'out' as const, hofTrack: !!e?.hofTrack, lost: e?.lost, missed: !e && !!finish && l.leagueRank > 2, cardId: e?.cardId };   // the HOF race (weeks 15–17) carries on after a team is out of the pods
    if (e.stage === 'finals') return { kind: 'finals' as const, hofTrack: e.hofTrack, finals: e.finals };
    return { kind: 'pod' as const, pod: e.pod, round: e.round, hofTrack: e.hofTrack, cardId: e.cardId, podRank: e.podRank ?? null, podScore: e.podScore ?? null, podStarted: !!e.podStarted, podAdvancing: !!e.podAdvancing || sv.wild.includes(e.cardId), final: sv.final && !!e.podStarted, podLeft: e.podLeft ?? null };
  }, [playoffs, nftByLeague, sv.wild, sv.final, finish]);
  // How a finished team's season ended, for the chips, headings and order: lost in Round 2 / Round 1, or never made the playoffs.
  const endOf = React.useCallback((l: League): 'r2' | 'r1' | 'missed' | 'out' | null => {
    const k = playoffFor(l);
    if (k?.kind === 'out') return k.lost ? (k.lost.round === 2 ? 'r2' : 'r1') : k.missed ? 'missed' : 'out';
    return k?.kind === 'pod' && k.final && !k.podAdvancing ? 'out' : null;
  }, [playoffFor]);
  const [podView, setPodView] = useState<{ round: number; pod: number; cardId?: string } | null>(null);
  const [hofOpen, setHofOpen] = useState(false);
  const [myPodsOpen, setMyPodsOpen] = useState(false);
  const openFinals = () => { setPodView(null); setGameweek(currentGameweek); router.push('/teams?view=leaderboard'); window.scrollTo({ top: 0 }); };
  const [kfflOpen, setKfflOpen] = useState(false);

  const [viewMode, setViewMode] = useState<ViewMode>('myteams');

  // Switch to My Teams when auth loads (isLoggedIn starts false, becomes true after auth)
  // `?view=leaderboard` (home-page Leaderboard button, 2026-09-10) opens the
  // leaderboard directly instead of My Teams — only once the season UI is live.
  // The view lives in the URL (?view=leaderboard). 2026-12-15 (Boris): from the leaderboard, tapping "Teams" in the
  // header did nothing because it was the same route with only local state — now any link to /teams returns here.
  const router = useRouter();
  const [urlView, setUrlView] = useState<string | null>(null);
  React.useEffect(() => {
    if (!isLoggedIn) return;
    setViewMode(seasonUiLive() && urlView === 'leaderboard' ? 'leaderboard' : 'myteams');
  }, [isLoggedIn, urlView]);

  const [gameweek, setGameweek] = useState<string>(currentGameweek);
  const [teamSearch, setTeamSearch] = useState<string[]>([]);
  const [leagueQuery, setLeagueQuery] = useState('');
  const [teamQuery, setTeamQuery] = useState('');
  const [teamsPage, setTeamsPage] = useState(0);
  // Season live: best league rank first (advancing teams on top), then the
  // pre-season league-number orders.
  // 'weekly' = best overall weekly rank first (Nick W, 2026-09-22). Same rows, same data — pure client-side sort.
  const [sortOrder, setSortOrder] = useState<'rank' | 'weekly' | 'oldest' | 'newest'>(() => (seasonUiLive() ? 'rank' : 'newest'));
  // Standing filter (2026-09-15, user ask: "how many of my teams are in 1st / 2nd"). Pure client-side — the
  // numbers are already on every league row, so this costs nothing.
  // 'all' | league place 1–10 | 'top5' (overall weekly top 5). Boris 2026-09-21: show every place they hold, not just 1st/2nd.
  const [rankFilter, setRankFilter] = useState<'all' | 'top5' | 'playoffs' | 'finals' | 'hof' | 'out' | 'r2' | 'r1' | 'missed' | 'adv' | 'chase' | 'money' | number>('all');
  // Prize money still sitting on a team's card (0 if none).
  const moneyOn = React.useCallback((l: League) => (cardWinnings.byToken.get(nftByLeague.get(l.id)?.tokenId ?? l.tokenId ?? '') ?? cardWinnings.byDraft.get(String(l.id).split('::')[0]))?.onCard ?? 0, [cardWinnings.byToken, cardWinnings.byDraft, nftByLeague]);
  // Type filter persists in the URL (?type=jackpot) so a refresh / hard refresh
  // keeps you on the same tab instead of bouncing back to All.
  const [typeFilter, setTypeFilter] = useState<'all' | 'jackpot' | 'hof' | 'jackhof' | 'pro' | 'founder'>(() => {
    if (typeof window === 'undefined') return 'all';
    const t = new URLSearchParams(window.location.search).get('type');
    return t === 'jackpot' || t === 'hof' || t === 'jackhof' || t === 'pro' || t === 'founder' ? t : 'all';
  });
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    if (typeFilter === 'all') url.searchParams.delete('type');
    else url.searchParams.set('type', typeFilter);
    window.history.replaceState(null, '', url.toString());
  }, [typeFilter]);

  // Closed list of valid filter chips: every team-position seen across
  // leagues + the type aliases (Jackpot/HOF/Pro). Restricts the chip
  // search so users can't type something that doesn't exist.
  const searchOptions = useMemo(() => {
    const set = new Set<string>();
    leagues.forEach(l => {
      l.roster.forEach(r => {
        if (r.teamPosition) set.add(r.teamPosition);
        const team = r.teamPosition.split(' ')[0];
        if (team) set.add(team);
      });
    });
    set.add('Jackpot');
    set.add('HOF');
    set.add('Pro');
    set.add('Founder');
    return [...set].sort();
  }, [leagues]);
  const TEAMS_PER_PAGE = 20;

  // Modal state
  const [modalLeague, setModalLeague] = useState<League | null>(null);
  const [modalTab, setModalTab] = useState<ModalTab>('roster');
  const [modalInitialPlayer, setModalInitialPlayer] = useState<string | undefined>();

  // Update gameweek when API returns
  React.useEffect(() => {
    if (currentGameweek) setGameweek(currentGameweek); // same-value set is a no-op
  }, [currentGameweek]);

  // Filter by search query, type filter, and sort by league number
  const filteredLeagues = useMemo(() => {
    let result = [...mergedLeagues];

    // Type filter buttons. Founder is an OVERLAY, not a draft type — a Founder
    // team is also Pro/JP/HOF — so it filters by Founder-Draft membership
    // (same tokenId set that drives the FOUNDER pill on the cards).
    if (typeFilter === 'founder') {
      result = result.filter((league) => founderTeamIds.has(nftByLeague.get(league.id)?.tokenId ?? ''));
    } else if (typeFilter !== 'all') {
      result = result.filter((league) => league.type === typeFilter);
    }
    if (typeof rankFilter === 'number') result = result.filter((l) => { if (!playoffs.ready) return l.leagueRank === rankFilter; const k = playoffFor(l); return k?.kind === 'pod' && !!k.podStarted && k.podRank === rankFilter; });
    else if (rankFilter === 'top5') result = result.filter((l) => l.weeklyRank > 0 && l.weeklyRank <= 5);
    else if (rankFilter === 'playoffs') result = result.filter((l) => { const k = playoffFor(l)?.kind; return k === 'pod' || k === 'finals'; });
    else if (rankFilter === 'finals') result = result.filter((l) => playoffFor(l)?.kind === 'finals');
    else if (rankFilter === 'hof') result = result.filter((l) => !!playoffFor(l)?.hofTrack);
    else if (rankFilter === 'out' || rankFilter === 'r2' || rankFilter === 'r1' || rankFilter === 'missed') result = result.filter((l) => endOf(l) === rankFilter);
    else if (rankFilter === 'money') result = result.filter((l) => moneyOn(l) > 0);
    else if (rankFilter === 'adv') result = result.filter((l) => { const k = playoffFor(l); return k?.kind === 'pod' && k.podStarted && k.podAdvancing; });
    else if (rankFilter === 'chase') result = result.filter((l) => { const k = playoffFor(l); return k?.kind === 'pod' && k.podStarted && !k.podAdvancing; });

    // League # query — partial match on the league's display number.
    const lq = leagueQuery.trim().replace(/^#/, '');
    if (lq) {
      result = result.filter((league) => {
        const fromName = league.name.match(/#\s*(\d+)/)?.[1] ?? '';
        const fromNft = String(nftByLeague.get(league.id)?.leagueNumber ?? '');
        return fromName.includes(lq) || fromNft.includes(lq);
      });
    }

    // Team # query — partial match on the team's on-chain token id (Team #).
    const tq = teamQuery.trim().replace(/^#/, '');
    if (tq) {
      result = result.filter((league) => String(nftByLeague.get(league.id)?.tokenId ?? '').includes(tq));
    }

    if (teamSearch.length > 0) {
      // AND across chips: every chip must match something on the league.
      const terms = teamSearch.map(t => t.trim().toLowerCase().replace(/^#/, '')).filter(Boolean);

      const typeAliases: Record<string, string> = {
        'jp': 'jackpot', 'jackpot': 'jackpot',
        'hof': 'hof', 'hall of fame': 'hof',
        'pro': 'pro',
      };

      result = result.filter((league) => {
        // Every term must match something on this league (AND)
        return terms.every(q => {
          const matchedType = typeAliases[q];
          if (matchedType && league.type === matchedType) return true;
          // "Founder" chip — membership overlay, not a league.type value.
          if (q === 'founder' && founderTeamIds.has(nftByLeague.get(league.id)?.tokenId ?? '')) return true;
          if (league.name.toLowerCase().includes(q)) return true;
          if (league.id.toLowerCase().includes(q)) return true;
          const numMatch = league.name.match(/#(\d+)/);
          if (numMatch && numMatch[1].includes(q)) return true;
          if (league.roster.some(p => p.teamPosition.toLowerCase().includes(q) || p.slot.toLowerCase().includes(q))) return true;
          return false;
        });
      });
    }
    // Sort by League # — the user-facing monotonic number in the
    // displayName ("League #1201"). Higher league # = more recent draft.
    // The previous cardId-timestamp sort surfaced when the NFT was MINTED,
    // not when the draft was played — tokens minted months ago but used
    // in a recent draft sorted to the bottom, hiding the user's newest
    // results. League # increments per fill across the whole product, so
    // it's the right monotonic signal.
    //
    // Tie-breaker: slot id trailing digits, then leaving order stable.
    result.sort((a, b) => {
      const leagueNumA = parseInt(a.name.match(/#(\d+)/)?.[1] || '0', 10);
      const leagueNumB = parseInt(b.name.match(/#(\d+)/)?.[1] || '0', 10);
      if (sortOrder === 'weekly') {
        // Best weekly rank first (unranked last); ties by this week's points, then newest league.
        const wa = a.weeklyRank > 0 ? a.weeklyRank : Number.MAX_SAFE_INTEGER;
        const wb = b.weeklyRank > 0 ? b.weeklyRank : Number.MAX_SAFE_INTEGER;
        if (wa !== wb) return wa - wb;
        const sa = Number((a as { weeklyScore?: number }).weeklyScore ?? 0), sb = Number((b as { weeklyScore?: number }).weeklyScore ?? 0);
        if (sa !== sb) return sb - sa;
        return leagueNumB - leagueNumA;
      }
      if (sortOrder === 'rank' && playoffs.ready) {
        // Playoffs: teams still alive first (Finals, then pods), eliminated last.
        // Pod teams first, best live pod place on top (1st, 2nd, …); then teams waiting in the Finals; eliminated last.
        const ka = playoffFor(a), kb = playoffFor(b);
        const g = (k: ReturnType<typeof playoffFor>) => (k?.kind === 'pod' ? 0 : k?.kind === 'finals' ? 1 : 2);
        const ga = g(ka), gb = g(kb);
        if (ga !== gb) return ga - gb;
        if (ga === 1) {   // Finals: best place first
          const fa = ka?.kind === 'finals' && ka.finals?.started ? ka.finals.rank : 999, fb = kb?.kind === 'finals' && kb.finals?.started ? kb.finals.rank : 999;
          if (fa !== fb) return fa - fb;
        }
        if (ga === 0) {
          const pa = ka?.kind === 'pod' && ka.podStarted && ka.podRank ? ka.podRank : 99;
          const pb = kb?.kind === 'pod' && kb.podStarted && kb.podRank ? kb.podRank : 99;
          if (pa !== pb) return pa - pb;
          const sa = Number((a as { weeklyScore?: number }).weeklyScore ?? 0), sb = Number((b as { weeklyScore?: number }).weeklyScore ?? 0);
          if (sa !== sb) return sb - sa;
        }
        if (ga === 2) {   // finished: furthest first (Round 2, Round 1, missed), then best pod place
          const o = { r2: 0, r1: 1, missed: 2, out: 3 }; const ea = o[endOf(a) ?? 'out'], eb = o[endOf(b) ?? 'out'];
          if (ea !== eb) return ea - eb;
          const la = ka?.kind === 'out' ? ka.lost?.rank ?? 99 : 99, lb = kb?.kind === 'out' ? kb.lost?.rank ?? 99 : 99;
          if (la !== lb) return la - lb;
        }
      }
      if (sortOrder === 'rank') {
        // 1st..10th, unscored teams last; ties by season points, then newest league.
        const ra = a.leagueRank > 0 ? a.leagueRank : 99;
        const rb = b.leagueRank > 0 ? b.leagueRank : 99;
        if (ra !== rb) return ra - rb;
        if (a.seasonScore !== b.seasonScore) return b.seasonScore - a.seasonScore;
        return leagueNumB - leagueNumA;
      }
      if (leagueNumA !== leagueNumB) {
        return sortOrder === 'oldest' ? leagueNumA - leagueNumB : leagueNumB - leagueNumA;
      }
      const idNumA = parseInt(a.id.match(/(\d+)$/)?.[1] || '0', 10);
      const idNumB = parseInt(b.id.match(/(\d+)$/)?.[1] || '0', 10);
      return sortOrder === 'oldest' ? idNumA - idNumB : idNumB - idNumA;
    });
    return result;
  }, [mergedLeagues, teamSearch, sortOrder, typeFilter, rankFilter, leagueQuery, teamQuery, nftByLeague, founderTeamIds, playoffs.ready, playoffFor, endOf, moneyOn]);

  // Paginate
  const totalTeamPages = Math.ceil(filteredLeagues.length / TEAMS_PER_PAGE);
  const paginatedLeagues = useMemo(() => {
    const start = teamsPage * TEAMS_PER_PAGE;
    return filteredLeagues.slice(start, start + TEAMS_PER_PAGE);
  }, [filteredLeagues, teamsPage]);

  // Playoffs grouping (Boris 2026-12-18): slim headings where the live pod place changes — "1st in pod · 30",
  // "2nd in pod · 34", a green "Top 2 advance" line, "3rd in pod · 22" … then Finals and Eliminated. Only in the
  // default best-place order with no single-place filter; teams are already sorted this way, so it's labels only.
  const groupOf = React.useCallback((l: League): string => {
    const k = playoffFor(l);
    if (k?.kind === 'pod') return k.podStarted && k.podRank ? `p${k.podRank}` : 'alive';
    if (k?.kind === 'finals') return 'finals';
    return endOf(l) ?? 'out';
  }, [playoffFor, endOf]);
  const groupsOn = playoffs.ready && sortOrder === 'rank' && typeof rankFilter !== 'number' && rankFilter !== 'top5';
  const groupCounts = useMemo(() => {
    const m = new Map<string, number>();
    if (groupsOn) for (const l of filteredLeagues) { const g = groupOf(l); m.set(g, (m.get(g) ?? 0) + 1); }
    return m;
  }, [groupsOn, filteredLeagues, groupOf]);
  // prev = the team before this one in the WHOLE list (not just this page); the heading repeats at the top of each page.
  const groupHead = (l: League, prev: League | null, firstOnPage: boolean): React.ReactNode => {
    if (!groupsOn) return null;
    const g = groupOf(l); const pg = prev ? groupOf(prev) : null;
    if (g === pg && !firstOnPage) return null;
    const place = /^p\d/.test(g) ? Number(g.slice(1)) : 0;
    const prevPlace = pg && pg.startsWith('p') ? Number(pg.slice(1)) : 0;
    const ord = (n: number) => `${n}${n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'}`;
    const label = place ? `${ord(place)} in pod` : g === 'alive' ? 'Still alive' : g === 'finals' ? 'In the Finals' : g === 'r2' ? 'Out in Round 2' : g === 'r1' ? 'Out in Round 1' : g === 'missed' ? 'Missed playoffs' : 'Eliminated';
    const tone = place === 1 ? 'text-banana' : place === 2 ? 'text-green-400' : g === 'finals' ? 'text-banana' : g === 'out' || g === 'r2' || g === 'r1' || g === 'missed' ? 'text-white/40' : 'text-white/70';
    // The cut sits above the first group outside the top 2 (also at the top of a later page that starts below it).
    // Drawn once: where the list crosses from the top 2 to 3rd-or-lower (or at the very top if none of their teams are in a top 2).
    const cut = place >= 3 && g !== pg && (pg === null || prevPlace === 1 || prevPlace === 2);
    // Desktop (Boris 2026-12-19): the per-place headings left one-card rows with empty space beside them in the
    // two-column grid, so on wide screens the cards flow continuously (each card shows its place) and only the cut line stays.
    return (
      <div className={cut ? 'col-span-full' : 'col-span-full sm:hidden'}>
        {cut && (
          <div className="flex items-center gap-3 mb-3 sm:mb-0" aria-hidden="true">
            <span className="h-px flex-1 bg-green-400/40" />
            <span className="text-[10px] font-semibold uppercase tracking-wider text-green-400/80">{roundFinal ? 'Top 2 advanced' : 'Top 2 advance'}</span>
            <span className="h-px flex-1 bg-green-400/40" />
          </div>
        )}
        <p className={`sm:hidden px-1 text-[11px] font-bold uppercase tracking-wider ${tone}`}>{label}<span className="text-white/35 font-semibold"> · {groupCounts.get(g) ?? 0}</span>{place >= 1 && place <= 2 ? <span className="text-white/35 font-semibold normal-case tracking-normal"> · {roundFinal ? 'advanced' : 'advancing'}</span> : null}</p>
      </div>
    );
  };

  // Reset page when search or filter changes
  React.useEffect(() => { setTeamsPage(0); }, [teamSearch, typeFilter, rankFilter, leagueQuery, teamQuery]);

  const handleOpenModal = (league: League, tab: ModalTab) => {
    setModalLeague(league);
    setModalTab(tab);
  };

  const handleOpenLeagueFromLookup = (draftId: string, options?: { tab?: string; wallet?: string; name?: string; level?: string }) => {
    // The BBB # ("BBB #1324") is the user-facing league number; the draftId's
    // trailing digits are the per-type counter and diverge from it.
    const leagueNum = draftId.match(/(\d+)$/)?.[1] || draftId;
    const name = options?.name?.trim() ? options.name.trim().replace(/^BBB\s*#/, 'League #') : `League #${leagueNum}`;
    const lvl = (options?.level || '').toLowerCase();
    const type: ContestType = lvl.includes('jackhof') ? 'jackhof' : lvl.includes('jackpot') ? 'jackpot' : (lvl.includes('hof') || lvl.includes('hall')) ? 'hof' : 'regular';
    setModalLeague({
      id: draftId,
      name,
      contestId: '',
      type,
      leagueRank: 0,
      weeklyRank: 0,
      weeklyScore: 0,
      seasonScore: 0,
      status: 'completed',
      roster: [],
      draftDate: '',
    });
    setModalTab((options?.tab as ModalTab) || 'roster');
    setModalInitialPlayer(options?.wallet);
  };

  // Draft type breakdown for portfolio card
  // Count from mergedLeagues — the teams the user CURRENTLY owns (drafted teams
  // minus any whose NFT is no longer on-chain-owned by this wallet). This is the
  // exact set rendered, so the chip totals always match the list (no more
  // "All (33)" over "21 teams"), and the counts reflect real current ownership.
  const typeBreakdown = useMemo(() => {
    // founder overlaps the three types (a Founder team is also Pro/JP/HOF),
    // so it's counted separately and NOT added to the All total.
    const counts = { jackpot: 0, hof: 0, jackhof: 0, pro: 0, founder: 0 };
    mergedLeagues.forEach((l) => {
      if (l.type === 'jackpot') counts.jackpot++;
      else if (l.type === 'hof') counts.hof++;
      else if (l.type === 'jackhof') counts.jackhof++;
      else counts.pro++;
      if (founderTeamIds.has(nftByLeague.get(l.id)?.tokenId ?? '')) counts.founder++;
    });
    return counts;
  }, [mergedLeagues, founderTeamIds, nftByLeague]);

  return (
    <div className="w-full px-4 sm:px-8 lg:px-12 py-8">
      <React.Suspense fallback={null}><ViewParamSync onView={setUrlView} /></React.Suspense>
      {/* Page header — pure My Teams for now. The Week selector + My Teams /
          Leaderboard toggle return when the season starts (scores exist). */}
      <div className="flex flex-wrap items-start justify-between gap-3 mb-8">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
            {viewMode === 'myteams' && (isLoggedIn || authLoading) ? 'Teams' : 'Leaderboard'}
          </h1>
        </div>
        {viewMode !== 'myteams' && isLoggedIn && !promosRetired() && (
          <button type="button" onClick={() => router.push('/teams', { scroll: false })} className="px-3 py-2 text-sm font-medium text-banana/90 hover:text-banana border border-banana/30 hover:border-banana/50 rounded-lg transition-all flex-shrink-0">
            My Teams
          </button>
        )}
        {/* Sort lives beside the title (Boris 2026-12-19): it wrapped onto its own line between the chip rows on a phone. */}
        {viewMode === 'myteams' && playoffs.ready && mergedLeagues.length > 0 && (
                        <button
                          onClick={() => setSortOrder(prev => prev === 'rank' ? 'weekly' : prev === 'weekly' ? 'newest' : prev === 'newest' ? 'oldest' : 'rank')}
                          title="Change the order"
                          aria-label="Change the sort order"
                          className="shrink-0 self-center inline-flex items-center gap-1.5 whitespace-nowrap px-2 py-1.5 text-[11px] sm:px-3 sm:text-[12px] rounded-[10px] font-semibold border bg-white/[0.03] border-white/[0.12] text-white/75 hover:text-white hover:bg-white/[0.07] active:scale-95 transition-all"
                        >
                          {/* up/down arrows = "tap to change the order" */}
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7 4v16" /><path d="M3 8l4-4 4 4" /><path d="M17 20V4" /><path d="M13 16l4 4 4-4" /></svg>
                          <span className="text-white/40 font-medium">Sort:</span>{sortOrder === 'rank' ? (roundWeek >= 17 ? 'Finals place' : 'Pod place') : sortOrder === 'weekly' ? 'Week score' : sortOrder === 'oldest' ? 'Oldest' : 'Newest'}
                        </button>
        )}
        {/* Exposure + Marketplace — on the right of the Teams header, same spot
            and treatment as Rankings on the drafting page. Exposure is a view
            of this same roster; Marketplace is where you buy/sell these teams. */}
        {viewMode === 'myteams' && !promosRetired() && (
          <div className="flex items-center gap-2 flex-shrink-0">
            {/* Season live (kickoff 9/9/2026): global board + league lookup. */}
            {seasonUiLive() && (
              <button
                type="button"
                onClick={() => router.push('/teams?view=leaderboard', { scroll: false })}
                className="px-3 py-2 text-sm font-medium text-banana/90 hover:text-banana border border-banana/30 hover:border-banana/50 rounded-lg transition-all"
              >
                Leaderboard
              </button>
            )}
            <Link
              href="/marketplace"
              className="px-3 py-2 text-sm font-medium text-white/60 hover:text-white border border-white/10 hover:border-white/20 rounded-lg transition-all"
            >
              Marketplace
            </Link>
            <Link
              href="/exposure"
              className="px-3 py-2 text-sm font-medium text-white/60 hover:text-white border border-white/10 hover:border-white/20 rounded-lg transition-all"
            >
              Exposure
            </Link>
          </div>
        )}
      </div>

      {/* MY TEAMS VIEW — also render while auth is still rehydrating on refresh
          (authLoading), so the page keeps the My Teams layout instead of briefly
          flashing the leaderboard before isLoggedIn flips true. */}
      {(isLoggedIn || authLoading) && viewMode === 'myteams' && (
        <>
          {/* Type filters + roster search — one clean row */}
          {mergedLeagues.length > 0 && (
            <>
              <div className="flex flex-col sm:flex-row sm:items-center gap-3 mb-5">
                <div className="flex flex-wrap gap-2 sm:flex-nowrap sm:flex-shrink-0">
                  {([
                    { key: 'all', label: `All (${typeBreakdown.pro + typeBreakdown.jackpot + typeBreakdown.hof + typeBreakdown.jackhof})`, color: 'white' },
                    { key: 'pro', label: `Pro (${typeBreakdown.pro})`, color: '#a855f7' },
                    { key: 'jackpot', label: `Jackpot (${typeBreakdown.jackpot})`, color: '#ef4444' },
                    { key: 'hof', label: `HOF (${typeBreakdown.hof})`, color: '#D4AF37' },
                    // Only rendered once one exists — no point advertising an empty ultra-rare tab.
                    ...(typeBreakdown.jackhof > 0 ? [{ key: 'jackhof', label: `JackHOF (${typeBreakdown.jackhof})`, color: '#ef6c37' } as const] : []),
                    // Cyan matches the FOUNDER pill on the cards.
                    { key: 'founder', label: `Founder (${typeBreakdown.founder})`, color: '#06b6d4' },
                  ] as const).map(({ key, label, color }) => (
                    <button
                      key={key}
                      onClick={() => setTypeFilter(key)}
                      className={`px-3 sm:px-4 py-2 whitespace-nowrap rounded-[10px] text-[13px] font-medium transition-all border ${
                        typeFilter === key
                          ? 'bg-white/10 border-white/20 text-white'
                          : 'bg-white/[0.03] border-white/[0.06] text-white/40 hover:text-white/60 hover:bg-white/[0.06]'
                      }`}
                      style={typeFilter === key && key !== 'all' ? { borderColor: color, color } : undefined}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {/* Search group — right-aligned on desktop (aligns to the card grid's
                    right edge), full-width stack on mobile. */}
                <div className="flex items-center gap-2 w-full sm:w-auto sm:ml-auto">
                  <div className="flex-1 sm:flex-none sm:w-[220px] min-w-0">
                    <MultiChipSearch
                      chips={teamSearch}
                      onChange={setTeamSearch}
                      options={searchOptions}
                      placeholder="Roster slot"
                      className="w-full"
                    />
                  </div>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={leagueQuery}
                    onChange={(e) => setLeagueQuery(e.target.value)}
                    placeholder="League #"
                    className="w-[96px] sm:w-[110px] flex-shrink-0 px-3 py-2 rounded-[10px] bg-white/[0.03] border border-white/[0.06] text-[13px] font-medium text-white placeholder:text-white/40 focus:border-banana/50 hover:bg-white/[0.06] outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                  />
                  <input
                    type="number"
                    inputMode="numeric"
                    value={teamQuery}
                    onChange={(e) => setTeamQuery(e.target.value)}
                    placeholder="Team #"
                    className="w-[88px] sm:w-[110px] flex-shrink-0 px-3 py-2 rounded-[10px] bg-white/[0.03] border border-white/[0.06] text-[13px] font-medium text-white placeholder:text-white/40 focus:border-banana/50 hover:bg-white/[0.06] outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                  />
                </div>
              </div>
              {teamSearch.length > 1 && (
                <p className="text-white/20 text-[10px] -mt-3 mb-4 ml-1">Showing teams that match ALL filters</p>
              )}
            </>
          )}

          {/* Loading skeleton — show only when we don't YET have a leagues answer
              (auth still rehydrating, or the query has no cached/resolved data).
              Keyed on hasData (NOT isLoading/isValidating): hasData survives
              navigation via the module cache, so entering this page from another
              page — where the query already resolved — shows the empty/data state
              immediately instead of flashing the skeleton. And it never flips back
              to skeleton on a background revalidation (the old flicker). */}
          {mergedLeagues.length === 0 && (authLoading || !leaguesQuery.hasData) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 min-[1800px]:grid-cols-4 gap-4 sm:gap-5 mb-8">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="rounded-2xl overflow-hidden border border-white/[0.06] bg-white/[0.02]">
                  <div className="aspect-[4/5] bg-white/[0.04] animate-pulse" />
                  <div className="px-4 pt-3.5 pb-1 flex items-center justify-between">
                    <div className="h-4 w-24 bg-white/[0.06] rounded animate-pulse" />
                    <div className="h-3 w-20 bg-white/[0.04] rounded animate-pulse" />
                  </div>
                  <div className="px-4 pb-4 pt-2 flex gap-2">
                    {Array.from({ length: 3 }).map((_, j) => (
                      <div key={j} className="flex-1 h-8 bg-white/[0.05] rounded-lg animate-pulse" />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Team cards */}
          {mergedLeagues.length > 0 && (
            <div className="space-y-3 mb-6">
              {filteredLeagues.length > 0 ? (
                <>
                  {/* Playoff summary — alive / Finals / HOF track / eliminated. Chips filter. */}
                  {playoffs.ready && (() => {
                    const kinds = mergedLeagues.map((l) => playoffFor(l));
                    const alive = kinds.filter((k) => k?.kind === 'pod' || k?.kind === 'finals').length;
                    const fin = kinds.filter((k) => k?.kind === 'finals').length;
                    const hofN = kinds.filter((k) => k?.hofTrack).length;
                    const ends = mergedLeagues.map((l) => endOf(l)); const ended = (e: 'r2' | 'r1' | 'missed' | 'out') => ends.filter((x) => x === e).length;
                    const moneyTeams = mergedLeagues.filter((l) => moneyOn(l) > 0).length;
                    const pchip = (key: 'playoffs' | 'finals' | 'hof' | 'out' | 'r2' | 'r1' | 'missed' | 'adv' | 'chase' | 'money', label: string, tone: string) => (
                      <button
                        key={key}
                        onClick={() => setRankFilter((cur) => (cur === key ? 'all' : key))}
                        className={`shrink-0 whitespace-nowrap px-2 py-1.5 text-[11px] sm:px-3 sm:text-[12px] rounded-[10px] font-semibold border transition-all ${rankFilter === key ? `bg-white/10 border-white/20 ${tone}` : `bg-white/[0.03] border-white/[0.06] ${tone} hover:bg-white/[0.06]`}`}
                      >
                        {label}
                      </button>
                    );
                    // Phone: each row is ONE line that swipes sideways (never a wall of wrapped chips); desktop wraps normally.
                    const pods = kinds.filter((k) => k?.kind === 'pod');
                    const hasPod = pods.length > 0; const podN = pods.length;
                    const podStartedAny = pods.some((k) => k?.kind === 'pod' && k.podStarted);
                    // The Finals (Week 17): no pods left, so the big button opens the finals board instead.
                    const finals = kinds.flatMap((k) => (k?.kind === 'finals' ? [k.finals] : []));
                    const inFinals = !hasPod && fin > 0 && finals.some(Boolean);
                    const finalsStarted = finals.some((f) => f?.started);
                    const finalsWin = finals.reduce((a, f) => a + (f?.win ?? 0), 0);
                    const podTop2 = pods.filter((k) => k?.kind === 'pod' && k.podAdvancing).length;
                    return (
                      <>
                      {/* Which round this is — one caption above everything (updates itself: Round 2 · Week 16, Finals · Week 17). */}
                      {hasPod && (
                        <div className="mb-3">
                          <MyPodsBanner onClick={() => setMyPodsOpen(true)} detail={roundFinal && podStartedAny ? `${playoffRoundLabel(roundWeek)} final · ${podTop2 === 0 ? 'none' : podTop2} of your ${podN === 1 ? 'teams' : `${podN} teams`} advanced · ${nextUp(roundWeek)}` : `${playoffRoundLabel(roundWeek)} · Week ${roundWeek} · ${podN} alive${podStartedAny ? ` · ${podTop2} in the top 2 right now` : ''}`} />
                        </div>
                      )}
                      {inFinals && (
                        <div className="mb-3">
                          <MyPodsBanner title="The Finals" onClick={openFinals} detail={finalsStarted ? `${fin === 1 ? 'Your team is' : `Your ${fin} teams are`} winning ${money(finalsWin)} right now` : `${fin === 1 ? 'Your team is' : `${fin} of your teams are`} in · everyone wins at least ${money(50)}`} />
                        </div>
                      )}
                      <p className={`${hasPod || inFinals ? 'hidden' : ''} px-1 mb-2 text-[11px] font-bold uppercase tracking-wider text-white/45`}>Playoffs<span className="text-white/30"> · </span><span className="text-banana">{playoffRoundLabel(roundWeek)}</span><span className="text-white/30"> · </span>{roundFinal ? 'Final' : `Week ${roundWeek}`}</p>
                      {(playoffs.kffl || hofN > 0) && (
                        <div className="flex flex-wrap items-center gap-2 px-1 mb-2">
                          {hofN > 0 && (
                            <button type="button" onClick={() => setHofOpen(true)} className="shrink-0 whitespace-nowrap px-3 py-1.5 rounded-[10px] text-[12px] font-semibold border bg-hof/10 border-hof/25 text-hof hover:bg-hof/20 transition-all">HOF standings ›</button>
                          )}
                          {playoffs.kffl && (
                            <button type="button" onClick={() => setKfflOpen(true)} className="shrink-0 whitespace-nowrap px-3 py-1.5 rounded-[10px] text-[12px] font-semibold border bg-white/[0.03] border-white/[0.12] text-white/80 hover:bg-white/[0.06] transition-all">KFFL Playoffs ›</button>
                          )}
                        </div>
                      )}
                      {/* Everything fits without sideways scrolling on a phone (Boris 2026-12-18): this row wraps; the pod places below are a 5-across grid = two lines for all ten. */}
                      <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 px-1 mb-2">
                        {roundFinal && hasPod ? pchip('adv', `Advanced · ${podTop2}`, 'text-green-400') : (hasPod || fin === 0) && pchip('playoffs', `Still alive · ${alive}`, 'text-banana')}
                        {fin > 0 && pchip('finals', `Finals · ${fin}`, 'text-banana')}
                        {hofN > 0 && pchip('hof', `HOF · ${hofN}`, 'text-hof')}
                        {([['r2', 'Out in Round 2'], ['r1', 'Out in Round 1'], ['missed', 'Missed playoffs'], ['out', 'Eliminated']] as const).map(([key, label]) => ended(key) > 0 && pchip(key, `${label} · ${ended(key)}`, 'text-white/45'))}
                        {moneyTeams > 0 && pchip('money', `Prize money · ${moneyTeams}`, 'text-banana')}
                      </div>
                      </>
                    );
                  })()}
                  {/* Standing summary — how many teams sit 1st…10th in their league, top-5 overall this week, money on cards. Chips filter. */}
                  {seasonUiLive() && (() => {
                    const byPlace = new Map<number, number>();
                    // Regular season: place in the league. Playoffs: LIVE place in this round's pod (the league finish is frozen).
                    for (const l of mergedLeagues) {
                      const k = playoffs.ready ? playoffFor(l) : null;
                      const place = playoffs.ready ? (k?.kind === 'pod' && k.podStarted && k.podRank ? k.podRank : 0) : l.leagueRank;
                      if (place >= 1 && place <= 10) byPlace.set(place, (byPlace.get(place) ?? 0) + 1);
                    }
                    const placed = Array.from(byPlace.values()).reduce((a, b) => a + b, 0);
                    const ordinal = (n: number) => `${n}${n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'}`;
                    const placeTone = (n: number) => (n === 1 ? 'text-banana' : n === 2 ? 'text-green-400' : 'text-white/80');
                    const top5 = mergedLeagues.filter((l) => l.weeklyRank > 0 && l.weeklyRank <= 5).length;
                    // 1st/2nd keep their colors (banana/green) even when not selected so they stand out from 3rd–10th (Boris 2026-09-21).
                    const chip = (key: typeof rankFilter, label: string, tone: string, always = false) => (
                      <button
                        key={key}
                        onClick={() => setRankFilter((cur) => (cur === key ? 'all' : key))}
                        className={`whitespace-nowrap py-1.5 rounded-[10px] font-semibold border transition-all ${playoffs.ready && typeof key === 'number' ? 'px-1 text-[11px] text-center sm:px-3 sm:text-[12px]' : 'shrink-0 px-3 text-[12px]'} ${
                          rankFilter === key ? `bg-white/10 border-white/20 ${tone}` : always ? `bg-white/[0.03] border-white/[0.06] ${tone} hover:bg-white/[0.06]` : 'bg-white/[0.03] border-white/[0.06] text-white/45 hover:text-white/70'
                        }`}
                      >
                        {label}
                      </button>
                    );
                    const moneyHere = playoffs.ready ? 0 : mergedLeagues.filter((l) => moneyOn(l) > 0).length; // in the playoffs the Prize money count lives in the row above
                    if (placed + (playoffs.ready ? 0 : top5) + moneyHere === 0) return null; // nothing to show yet
                    return (
                      <div className={playoffs.ready ? "grid grid-cols-5 gap-1.5 px-1 mb-3 sm:flex sm:flex-wrap sm:items-center sm:gap-2" : "flex flex-wrap items-center gap-2 px-1 mb-3"}>
                        {playoffs.ready && placed > 0 && <span className="hidden sm:inline-block shrink-0 w-[58px] text-[10px] font-bold uppercase tracking-wider text-white/40">Pod place</span>}
                        {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (byPlace.get(n) ?? 0) > 0 && (
                          <React.Fragment key={n}>
                            {/* a thin green mark where the top 2 end */}
                            {playoffs.ready && n >= 3 && !Array.from({ length: n - 3 }, (_, k) => k + 3).some((m) => (byPlace.get(m) ?? 0) > 0) && ((byPlace.get(1) ?? 0) + (byPlace.get(2) ?? 0) > 0) && <span className="hidden sm:block shrink-0 w-px h-5 bg-green-400/50" aria-hidden="true" />}
                            {chip(n, playoffs.ready ? `${ordinal(n)} · ${byPlace.get(n)}` : `${ordinal(n)} in league · ${byPlace.get(n)}`, placeTone(n), n <= 2)}
                          </React.Fragment>
                        ))}
                        {!playoffs.ready && top5 > 0 && chip('top5', `Top 5 overall this week · ${top5}`, 'text-banana')}
                        {/* Was a static "$X on your cards" total; now a count you can tap to see just those teams (Boris 2026-12-18). */}
                        {moneyHere > 0 && chip('money', `Prize money · ${moneyHere}`, 'text-banana', true)}
                      </div>
                    );
                  })()}
                  {/* Sort toggle (the chip already shows the count) */}
                  <div className={`${playoffs.ready ? 'hidden' : 'flex'} items-center justify-end px-1 mb-2`}>
                    <button
                      onClick={() => setSortOrder(prev => prev === 'rank' ? 'weekly' : prev === 'weekly' ? 'newest' : prev === 'newest' ? 'oldest' : (seasonUiLive() ? 'rank' : 'newest'))}
                      className="text-white/30 text-xs hover:text-white/60 transition-colors"
                    >
                      {sortOrder === 'rank' ? (playoffs.ready ? 'Best pod place first' : 'Best league rank first') : sortOrder === 'weekly' ? 'Best weekly rank first' : sortOrder === 'oldest' ? 'Oldest first ↑' : 'Newest first ↓'}
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 min-[1800px]:grid-cols-4 gap-4 sm:gap-5">
                    {paginatedLeagues.map((league, i) => (
                      <React.Fragment key={league.id}>
                      {groupHead(league, filteredLeagues[teamsPage * TEAMS_PER_PAGE + i - 1] ?? null, i === 0)}
                      <TeamCard
                        league={league}
                        onOpenModal={handleOpenModal}
                        index={i}
                        nickname={nicknames[league.id]}
                        onRename={setNickname}
                        walletAddress={user?.walletAddress}
                        marketplaceTeam={nftByLeague.get(league.id) ?? null}
                        isFounder={founderTeamIds.has(nftByLeague.get(league.id)?.tokenId ?? '')}
                        winningsOnCard={(cardWinnings.byToken.get(nftByLeague.get(league.id)?.tokenId ?? league.tokenId ?? '') ?? cardWinnings.byDraft.get(String(league.id).split('::')[0]))?.onCard ?? 0}
                        playoff={playoffFor(league)}
                        onOpenPod={() => { const p = playoffFor(league); if (p?.kind === 'finals') { openFinals(); return; } if (p?.kind === 'out' && p.lost) { setPodView({ round: p.lost.round, pod: p.lost.pod, cardId: p.cardId }); return; } if (p?.kind === 'pod' && p.pod) setPodView({ round: p.round ?? 1, pod: p.pod, cardId: p.cardId }); }}
                        onTransferWinnings={async (l) => {
                          const chainTok = nftByLeague.get(l.id)?.tokenId ?? l.tokenId;
                          // The prize record's own id: the token for normal cards, the seat id for late-linked seats.
                          const tok = (chainTok && cardWinnings.byToken.has(String(chainTok)) ? String(chainTok) : cardWinnings.byDraft.get(String(l.id).split('::')[0])?.tokenId) ?? chainTok;
                          if (!tok) return;
                          if (!confirm('Move this team\'s winnings into your Winnings balance? You can withdraw from there.')) return;
                          await cardWinnings.transfer([tok]);
                        }}
                        onListed={(tokenId, orderHash, price) => { patchMyNftListing(tokenId, { orderHash, price }); setTimeout(() => refetchMyNfts(), 12000); }}
                        onCancelled={(tokenId) => { patchMyNftListing(tokenId, null); setTimeout(() => refetchMyNfts(), 12000); }}
                      />
                      </React.Fragment>
                    ))}
                  </div>
                  {/* Pagination */}
                  {totalTeamPages > 1 && (
                    <div className="flex items-center justify-center gap-2 pt-2">
                      <button
                        onClick={() => setTeamsPage(Math.max(0, teamsPage - 1))}
                        disabled={teamsPage === 0}
                        className="text-xs px-3 py-1.5 rounded-lg bg-white/[0.04] text-white/50 hover:bg-white/[0.08] disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                      >
                        Prev
                      </button>
                      <span className="text-white/40 text-xs">
                        {teamsPage + 1} / {totalTeamPages}
                      </span>
                      <button
                        onClick={() => setTeamsPage(Math.min(totalTeamPages - 1, teamsPage + 1))}
                        disabled={teamsPage >= totalTeamPages - 1}
                        className="text-xs px-3 py-1.5 rounded-lg bg-white/[0.04] text-white/50 hover:bg-white/[0.08] disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                      >
                        Next
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <div className="text-center py-8 rounded-xl border border-white/[0.04] bg-white/[0.02]">
                  <p className="text-white/40 text-sm">
                    {teamSearch.length > 0 || leagueQuery.trim() || teamQuery.trim()
                      ? 'No teams match'
                      : typeFilter !== 'all'
                        ? `No ${typeFilter === 'jackpot' ? 'Jackpot' : typeFilter === 'hof' ? 'HOF' : typeFilter === 'founder' ? 'Founder' : 'Pro'} teams`
                        : 'No teams'}
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Empty state — once auth has resolved AND we have a real leagues answer
              (hasData) that's still empty. Keyed on hasData so it shows instantly on
              navigation (cached answer) and never bounces back to the skeleton. */}
          {mergedLeagues.length === 0 && !authLoading && leaguesQuery.hasData && (
            <div className="rounded-2xl border border-white/[0.06] bg-white/[0.02] px-6 py-16 text-center mb-8">
              <div className="text-4xl mb-4">🏈</div>
              <p className="text-white/50 font-medium mb-2">No teams yet</p>
              <p className="text-white/30 text-sm mb-6">Your drafted teams will show here.</p>
              <a
                href="/draft"
                className="inline-block px-6 py-2.5 bg-banana text-black font-semibold rounded-xl hover:bg-banana-dark transition-colors"
              >
                Start Drafting
              </a>
            </div>
          )}
        </>
      )}

      {/* LEADERBOARD VIEW — only once auth has RESOLVED, so a logged-in user
          refreshing never sees it flash before isLoggedIn settles. */}
      {!authLoading && (viewMode === 'leaderboard' || !isLoggedIn) && (
        <LeaderboardView
          gameweek={gameweek}
          weekOptions={Array.from({ length: currentWeekNumber() }, (_, i) => gameweekString(i + 1))}
          onGameweekChange={setGameweek}
          onOpenLeagueDetail={handleOpenLeagueFromLookup}
          onOpenKffl={playoffs.kffl ? () => setKfflOpen(true) : undefined}
          myBest={playoffs.ready ? playoffs.best : null}
          myPodCount={(() => { const p = playoffs.ready ? playoffs.entries.filter((e) => e.alive && !!e.pod) : []; const round = p[0]?.round ?? 0; const r = p.filter((e) => e.round === round); return r.length ? { round, teams: r.length, top: r.filter((e) => !!e.podAdvancing || sv.wild.includes(e.cardId)).length } : null; })()}
          onOpenMyPods={playoffs.ready && playoffs.entries.some((e) => e.alive && !!e.pod) ? () => setMyPodsOpen(true) : undefined}
        />
      )}

      {hofOpen && <HofTrackModal walletAddress={user?.walletAddress} onClose={() => setHofOpen(false)} />}
      {kfflOpen && <KfflModal walletAddress={user?.walletAddress} onClose={() => setKfflOpen(false)} />}
      {myPodsOpen && <MyPodsModal walletAddress={user?.walletAddress} onClose={() => setMyPodsOpen(false)} onOpenPod={(v) => setPodView(v)} />}
      {podView && (
        <PlayoffPodModal round={podView.round} pod={podView.pod} highlightCardId={podView.cardId} walletAddress={user?.walletAddress} onClose={() => setPodView(null)} />
      )}

      {/* League Detail Modal */}
      {modalLeague && (
        <LeagueDetailModal
          league={modalLeague}
          initialTab={modalTab}
          initialPlayer={modalInitialPlayer}
          walletAddress={user?.walletAddress ?? ''}
          imageUrl={nftByLeague.get(modalLeague.id)?.imageUrl ?? null}
          gameweek={viewMode === 'myteams' ? currentGameweek : gameweek /* a card on My Teams always opens this week, whatever round was last viewed on the leaderboard */}
          onClose={() => { setModalLeague(null); setModalInitialPlayer(undefined); }}
        />
      )}
    </div>
  );
}

/** Reads ?view= from the URL (needs its own Suspense boundary) and reports it up. */
function ViewParamSync({ onView }: { onView: (v: string | null) => void }) {
  const v = useSearchParams()?.get('view') ?? null;
  React.useEffect(() => { onView(v); }, [v, onView]);
  return null;
}
