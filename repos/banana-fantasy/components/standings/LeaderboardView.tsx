'use client';

import { MyPodsBanner } from '@/components/standings/MyPodsBanner';
import { TopPlayersList, type MyPodCount } from '@/components/standings/TopPlayersList';
import React, { useState, useMemo } from 'react';
import { formatScore } from '@/lib/formatters';
import { fetchJson } from '@/lib/appApiClient';
import { useSWRLike } from '@/hooks/useSWRLike';
import { useLeagueDetail } from '@/hooks/useStandings';
import { useDraftRoomUsers } from '@/hooks/useDraftRoomUsers';
import { getTruncatedAccountName, bananaPlaceholderName } from '@/utils/helpers';
import type { LeaderboardEntry } from '@/types';
import { AvatarWithBadge } from '@/components/badges/AvatarWithBadge';
import { HofTrackModal } from '@/components/standings/HofTrackModal';
import { FinalsBoard } from '@/components/standings/FinalsBoard';
import { currentWeekNumber, gameweekString, playoffRoundLabel } from '@/lib/season';
import { PlayoffPodModal } from '@/components/standings/PlayoffPodModal';
import { useAuth } from '@/hooks/useAuth';
import { shownWeek, useScoreVersion, useRefetchOnScoreVersion } from '@/hooks/useScoreVersion';

/** Owner wallet off a global-leaderboard row, whatever the Go API named it. */
function rowWallet(entry: unknown): string | null {
  if (!entry || typeof entry !== 'object') return null;
  const o = entry as Record<string, unknown>;
  const w = o.ownerWallet || o.walletAddress || o.cardId;
  return typeof w === 'string' && w.startsWith('0x') ? w : null;
}

interface LeaderboardViewProps {
  gameweek: string;
  /** Gameweeks the user may view (oldest → newest). When given with onGameweekChange, a week picker renders. */
  weekOptions?: string[];
  onGameweekChange?: (gameweek: string) => void;
  onOpenLeagueDetail?: (draftId: string, options?: { tab?: string; wallet?: string; name?: string; level?: string }) => void;
  /** Set only when the signed-in viewer has a team in a playoff pod: shows a My Pods button in the Playoffs section. */
  onOpenMyPods?: () => void;
  /** Set only for KFFL members (and admins): shows the private KFFL Playoffs board button in the Playoffs section. */
  onOpenKffl?: () => void;
  /** The signed-in viewer's top-scoring team this playoff round and its rank among all alive teams (the board lists only the top 200). */
  /** The signed-in viewer's own pod teams this round (total / in a top 2), for their row under Top Players. */
  myPodCount?: MyPodCount | null;
  myBest?: { rank: number; of: number; score: number; leagueName: string } | null;
}

/** League fields off a global-leaderboard row (the /api/leaderboard route adds them). */
function rowLeague(entry: unknown): { id: string; name: string; level: string } | null {
  if (!entry || typeof entry !== 'object') return null;
  const o = entry as Record<string, unknown>;
  const id = typeof o.leagueId === 'string' ? o.leagueId : '';
  if (!id) return null;
  return { id, name: typeof o.leagueName === 'string' ? o.leagueName : '', level: typeof o.level === 'string' ? o.level : '' };
}

type LevelFilter = 'all' | 'Pro' | 'HOF' | 'Jackpot' | 'JackHOF';
type SortField = 'SeasonScore' | 'WeekScore';
const WEEKLY_PRIZES = [250, 100, 50, 35, 20];

// Row tag for the league type, same colors as the filter pills and the Teams page cards.
function levelTag(level: string): { label: string; cls: string } | null {
  const l = level.toLowerCase().replace(/\s+/g, '');
  if (l === 'jackhof') return { label: 'JackHOF', cls: 'bg-jackpot/15 text-hof' };
  if (l === 'jackpot') return { label: 'Jackpot', cls: 'bg-jackpot/15 text-jackpot' };
  if (l === 'hof' || l === 'halloffame') return { label: 'HOF', cls: 'bg-hof/15 text-hof' };
  if (l === 'pro' || l === 'regular') return { label: 'Pro', cls: 'bg-pro/15 text-pro' };
  return null;
}

const filterPills: { id: LevelFilter; label: string; color: string }[] = [
  { id: 'all', label: 'All', color: 'bg-white/10 text-white/70 hover:bg-white/20' },
  { id: 'Pro', label: 'Pro', color: 'bg-pro/20 text-pro hover:bg-pro/30' },
  { id: 'HOF', label: 'HOF', color: 'bg-hof/20 text-hof hover:bg-hof/30' },
  { id: 'Jackpot', label: 'Jackpot', color: 'bg-jackpot/20 text-jackpot hover:bg-jackpot/30' },
  { id: 'JackHOF', label: 'JackHOF', color: 'bg-jackpot/20 text-hof hover:bg-jackpot/30' },
];

const PAGE_SIZE = 20;

export function LeaderboardView({ gameweek, weekOptions, onGameweekChange, onOpenLeagueDetail, onOpenMyPods, onOpenKffl, myBest, myPodCount }: LeaderboardViewProps) {
  const [level, setLevel] = useState<LevelFilter>('all');
  // Weekly is the default view (Boris 2026-09-21): the week's race is what people check in-season; Season is the right tab.
  const [sortFieldState, setSortField] = useState<SortField>('WeekScore');
  // Playoffs (Weeks 15–17, Boris 2026-12-15). Three sections: Playoffs (default — this round's points, only teams
  // still alive, week picker 15–17) · Regular Season (the board exactly as it was all season: Weekly/Season +
  // weeks 1–14, so nothing from the season is lost) · HOF. Before Week 15 none of this applies.
  const playoffsOn = currentWeekNumber() >= 15;
  const [section, setSection] = useState<'playoffs' | 'regular'>('playoffs');
  const inPlayoffs = playoffsOn && section === 'playoffs';
  const inRegular = playoffsOn && section === 'regular';
  // Playoffs list: every team (default) or one row per person. Pod rounds only; the finals have no top 2.
  const [who, setWho] = useState<'teams' | 'players'>('teams');
  const sortField: SortField = inPlayoffs ? 'WeekScore' : sortFieldState;
  // A finished round stays on screen until the next pods exist: treat it as the current one, and don't offer the empty next week.
  const sv = useScoreVersion(); const nowWeek = Math.min(shownWeek(sv, currentWeekNumber()), 17); // the Finals stay up after Week 17
  const propWeek = Math.min(Number(gameweek.match(/(\d+)$/)?.[1] ?? 0), Math.max(nowWeek, 1));
  const queryGw = inPlayoffs ? gameweekString(propWeek >= 15 ? propWeek : nowWeek) : inRegular ? (propWeek >= 1 && propWeek <= 14 ? gameweek : gameweekString(14)) : gameweek;
  const queryWeek = Number(queryGw.match(/(\d+)$/)?.[1] ?? 0);
  const playersMode = inPlayoffs && queryWeek < 17 && who === 'players';
  const finalsMode = inPlayoffs && queryWeek === 17; // one board of 155 with its own layout (FinalsBoard)
  const sectionWeeks = useMemo(() => (weekOptions ?? []).filter((gw) => { const n = Number(gw.match(/(\d+)$/)?.[1] ?? 0); return inPlayoffs ? n >= 15 && n <= nowWeek : inRegular ? n <= 14 : true; }), [weekOptions, inPlayoffs, inRegular, nowWeek]);
  // Weekly overall top-5 are the prize spots (Boris 2026-09-15): $250/$100/$50/$35/$20, weeks 1–14 (mirrors v2_contests/1).

  const [page, setPage] = useState(0);
  const [hofOpen, setHofOpen] = useState(false);
  const [podView, setPodView] = useState<{ round: number; pod: number; cardId?: string } | null>(null);
  const [leftOpen, setLeftOpen] = useState<string | null>(null); // row whose "N/15 left" list is expanded
  const [leagueInput, setLeagueInput] = useState('');
  const [leagueLookup, setLeagueLookup] = useState<string | null>(null);
  const [leagueLookupName, setLeagueLookupName] = useState<string | null>(null);

  const cacheKey = `leaderboard:${queryGw}:${level}:${sortField}:${inPlayoffs ? 'alive' : 'all'}`;
  // Current playoff round: ask for the same snapshot version every other playoff screen is showing, and move with them.
  const sentV = React.useRef('');
  const snapped = inPlayoffs && queryGw === gameweekString(nowWeek) && sv.on && !!sv.v;
  const { data: entries, isValidating, mutate: refetchBoard } = useSWRLike<LeaderboardEntry[]>(
    cacheKey,
    ({ signal }) => {
      sentV.current = snapped ? (sv.v as string) : '';
      return fetchJson<LeaderboardEntry[]>('/api/leaderboard', {
        signal,
        query: { gameweek: queryGw, level, orderBy: sortField, limit: '200', ...(inPlayoffs ? { alive: '1' } : {}), ...(snapped ? { v: sv.v as string } : {}) },
      });
    },
    { fallbackData: [], persist: true, enabled: !finalsMode },
  );
  useRefetchOnScoreVersion({ ...sv, on: snapped && !finalsMode }, refetchBoard, sentV);

  // Only once real weekly scores exist (Boris 2026-09-15: before the week's first game everyone is 0 and the
  // "top 5" is meaningless). Uses the loaded rows, so it flips on by itself once games start.
  const weeklyPrizeView = queryWeek <= 14 && sortField === 'WeekScore' && level === 'all' && (entries ?? []).slice(0, 5).some((e) => Number((e as { weeklyScore?: number }).weeklyScore ?? 0) > 0);

  const { user: authUser } = useAuth();
  const me = (authUser?.walletAddress || '').toLowerCase();
  // Client-side pagination
  const totalPages = Math.ceil((entries?.length ?? 0) / PAGE_SIZE);
  const pageEntries = useMemo(() => {
    const start = page * PAGE_SIZE;
    // "(You)" highlight is decided here on the device from each row's owner, so the request carries no wallet
    // and every viewer shares one cached copy of the board.
    return (entries || []).slice(start, start + PAGE_SIZE).map((e) => (me && rowWallet(e)?.toLowerCase() === me ? { ...e, isCurrentUser: true } : e));
  }, [entries, page, me]);

  // Resolve real profile names for the visible page (the global leaderboard
  // can come back with a wallet in the name slot). Keyed by the page's wallets,
  // so it only refetches when the page changes — no render loop. No-op if the
  // backend rows carry no wallet field.
  const pageWallets = useMemo(() => pageEntries.map(rowWallet).filter((w): w is string => !!w), [pageEntries]);
  const pageUsers = useDraftRoomUsers(pageWallets);

  // League lookup — fetch specific league standings
  const { data: leagueStandings, isValidating: leagueLookupLoading } = useLeagueDetail(leagueLookup, gameweek);

  const leagueEntries = useMemo(() => {
    return (leagueStandings || []).map((entry: unknown, idx: number) => {
      if (typeof entry !== 'object' || !entry) {
        return { rank: idx + 1, displayName: '-', weeklyScore: 0, seasonScore: 0, isCurrentUser: false };
      }
      const e = entry as Record<string, unknown>;
      return {
        rank: typeof e.rank === 'number' ? e.rank : idx + 1,
        // Real name if there is one; otherwise the "Banana #1234" default — never a wallet.
        displayName: getTruncatedAccountName(String(e.displayName || ''), String(e.ownerWallet || e.cardId || '')) ?? '',
        ownerWallet: String(e.ownerWallet || e.cardId || ''),
        weeklyScore: Number(e.weeklyScore ?? e.weekScore ?? e.scoreWeek ?? 0),
        seasonScore: Number(e.seasonScore ?? e.scoreSeason ?? 0),
        isCurrentUser: Boolean(e.isCurrentUser),
        pickCount: typeof e.pickCount === 'number' ? e.pickCount : undefined,
        roster: Array.isArray(e.roster) ? e.roster as string[] : undefined,
        leagueLevel: typeof e.leagueLevel === 'string' ? e.leagueLevel : typeof e.level === 'string' ? e.level : undefined,
      };
    });
  }, [leagueStandings]);

  // Reset page when filter changes
  const handleLevelChange = (l: LevelFilter) => {
    setLevel(l);
    setPage(0);
  };

  const handleLeagueLookup = () => {
    const raw = leagueInput.trim();
    if (!raw) {
      setLeagueLookup(null);
      return;
    }
    // Support full draft IDs
    if (raw.includes('draft-')) {
      setLeagueLookup(raw);
      return;
    }
    // Extract just the number from input like "league 7", "#7", "League #7", or just "7".
    // The league number is NOT the draft-id number — resolve it server-side.
    const numMatch = raw.match(/(\d+)/);
    if (!numMatch) {
      setLeagueLookup(null);
      return;
    }
    fetch(`/api/league-id?number=${numMatch[1]}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { draftId?: string; displayName?: string } | null) => { setLeagueLookup(body?.draftId || null); setLeagueLookupName(body?.displayName || null); })
      .catch(() => { setLeagueLookup(null); setLeagueLookupName(null); });
  };

  const clearLeagueLookup = () => {
    setLeagueLookup(null);
    setLeagueLookupName(null);
    setLeagueInput('');
  };

  return (
    <div>
      {hofOpen && <HofTrackModal walletAddress={me || null} onClose={() => setHofOpen(false)} />}
      {podView && <PlayoffPodModal round={podView.round} pod={podView.pod} highlightCardId={podView.cardId} walletAddress={me || null} onClose={() => setPodView(null)} />}
      {/* Filter pills + sort toggle */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div className={playersMode || finalsMode ? 'hidden md:flex md:invisible gap-2' : 'flex gap-2'}>
          {filterPills.map((pill) => (
            <button
              key={pill.id}
              onClick={() => handleLevelChange(pill.id)}
              className={`
                text-xs font-semibold px-3 py-1.5 rounded-full transition-all
                ${level === pill.id
                  ? pill.id === 'all'
                    ? 'bg-white/20 text-white ring-1 ring-white/30'
                    : `${pill.color} ring-1 ring-current/30`
                  : 'bg-white/[0.04] text-white/40 hover:text-white/60'
                }
              `}
            >
              {pill.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 bg-white/[0.04] rounded-lg p-0.5">
          {playoffsOn ? (
            <>
              <button onClick={() => { setSection('playoffs'); setPage(0); }} className={`text-xs px-3 py-1.5 rounded-md transition-colors ${inPlayoffs ? 'bg-banana text-black font-semibold' : 'text-white/50 hover:text-white/70'}`}>Playoffs</button>
              <button onClick={() => setHofOpen(true)} className="text-xs px-3 py-1.5 rounded-md transition-colors text-hof/80 hover:text-hof">HOF</button>
              <button onClick={() => { setSection('regular'); setPage(0); }} className={`text-xs px-3 py-1.5 rounded-md transition-colors ${inRegular ? 'bg-white/10 text-white/80' : 'text-white/35 hover:text-white/60'}`}>Regular Season</button>
            </>
          ) : (
            <>
              <button onClick={() => { setSortField('WeekScore'); setPage(0); }} className={`text-xs px-3 py-1.5 rounded-md transition-colors ${sortField === 'WeekScore' ? 'bg-banana text-black font-semibold' : 'text-white/50 hover:text-white/70'}`}>Weekly</button>
              <button onClick={() => { setSortField('SeasonScore'); setPage(0); }} className={`text-xs px-3 py-1.5 rounded-md transition-colors ${sortField === 'SeasonScore' ? 'bg-banana text-black font-semibold' : 'text-white/50 hover:text-white/70'}`}>Season</button>
            </>
          )}
        </div>
      </div>

      {inPlayoffs && onOpenMyPods && (
        <div className="mb-3"><MyPodsBanner onClick={onOpenMyPods} detail="All your pods in one place, closest to the cut first" /></div>
      )}
      {/* Where you stand (Boris 2026-12-20): most people aren't in the listed top 200, so say their best team's place outright. Current round only. */}
      {inPlayoffs && !finalsMode && myBest && queryWeek === currentWeekNumber() && queryWeek >= 17 && (
        <p className="mb-3 px-1 text-sm text-white/70">
          Your best team: <span className="font-bold text-banana">{myBest.rank.toLocaleString()}{(() => { const n = myBest.rank % 100; const d = n % 10; return n >= 11 && n <= 13 ? 'th' : d === 1 ? 'st' : d === 2 ? 'nd' : d === 3 ? 'rd' : 'th'; })()}</span>
          <span className="text-white/45"> of {myBest.of.toLocaleString()}</span>
          <span className="text-white/30"> · </span><span className="tabular-nums text-white/80">{formatScore(myBest.score)}</span>
          {myBest.leagueName ? <><span className="text-white/30"> · </span><span className="text-white/55">{myBest.leagueName}</span></> : null}
        </p>
      )}
      {inPlayoffs && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <p className={`text-xs text-white/45 ${finalsMode ? 'hidden' : ''}`}><span className="font-semibold text-white/70">Playoffs · {playoffRoundLabel(queryWeek)} · Week {queryWeek}</span>{queryWeek >= 17 ? '' : queryWeek < nowWeek || (sv.final && queryWeek === nowWeek) ? ' · Final · top 2 in each pod advanced' : ' · top 2 in each pod advance'}</p>
          {onOpenKffl && (
            <div className="flex items-center gap-2 shrink-0">
              {onOpenKffl && <button type="button" onClick={onOpenKffl} className="px-3 py-1.5 rounded-[10px] text-[12px] font-semibold border bg-white/[0.03] border-white/[0.12] text-white/80 hover:bg-white/[0.06] transition-all">KFFL Playoffs ›</button>}
            </div>
          )}
        </div>
      )}
      {inRegular && (
        <div className="flex flex-wrap items-center gap-3 mb-4">
          <div className="flex items-center gap-1 bg-white/[0.04] rounded-lg p-0.5">
            <button onClick={() => { setSortField('WeekScore'); setPage(0); }} className={`text-xs px-3 py-1.5 rounded-md transition-colors ${sortField === 'WeekScore' ? 'bg-white/15 text-white font-semibold' : 'text-white/45 hover:text-white/70'}`}>Weekly</button>
            <button onClick={() => { setSortField('SeasonScore'); setPage(0); }} className={`text-xs px-3 py-1.5 rounded-md transition-colors ${sortField === 'SeasonScore' ? 'bg-white/15 text-white font-semibold' : 'text-white/45 hover:text-white/70'}`}>Season</button>
          </div>
          <span className="text-xs text-white/40">Weeks 1–14 · final standings</span>
        </div>
      )}
      {/* Week picker — only once more than one week exists (season 2026-09-14:
          Week 1 stays viewable after the Tuesday 3am PT rollover). */}
      {sectionWeeks.length > 1 && onGameweekChange && (
        <div className="flex flex-wrap items-center gap-2 mb-5">
          <span className="text-[11px] uppercase tracking-wide text-white/30 font-semibold">{inPlayoffs ? 'Round' : 'Week'}</span>
          {sectionWeeks.map((gw) => {
            const n = gw.match(/(\d+)$/)?.[1] ?? gw;
            return (
              <button
                key={gw}
                onClick={() => { onGameweekChange(gw); setPage(0); }}
                className={`text-xs font-semibold px-3 py-1.5 rounded-full transition-all ${
                  gw === queryGw ? 'bg-white/20 text-white ring-1 ring-white/30' : 'bg-white/[0.04] text-white/40 hover:text-white/60'
                }`}
              >
                {inPlayoffs ? (playoffRoundLabel(Number(n)) || n) : n}
              </button>
            );
          })}
        </div>
      )}

      {inPlayoffs && queryWeek < 17 && (
        <div className="mb-5 inline-flex items-center gap-1 bg-white/[0.04] rounded-lg p-0.5">
          {(['teams', 'players'] as const).map((k) => (
            <button key={k} type="button" aria-pressed={who === k} onClick={() => setWho(k)} className={`text-xs px-4 py-1.5 rounded-md transition-colors ${who === k ? 'bg-white/15 text-white font-semibold' : 'text-white/50 hover:text-white/70'}`}>{k === 'teams' ? 'Teams' : 'Players'}</button>
          ))}
        </div>
      )}
      {playersMode && <TopPlayersList gameweek={queryGw} current={queryGw === gameweekString(nowWeek)} me={me} mine={myPodCount} />}

      {/* League lookup */}
      {finalsMode && <FinalsBoard me={me} />}
      <div className={`${playersMode || finalsMode ? 'hidden' : 'flex'} items-center gap-2 mb-5`}>
        <div className="relative flex-1 max-w-xs">
          <svg className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-white/30" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>
          </svg>
          <input
            type="text"
            value={leagueInput}
            onChange={(e) => setLeagueInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') handleLeagueLookup(); }}
            placeholder="Look up league # (e.g. 42)"
            className="w-full bg-white/[0.04] border border-white/[0.06] rounded-xl pl-9 pr-4 py-2 text-sm text-white placeholder:text-white/25 focus:outline-none focus:border-banana/40 focus:ring-1 focus:ring-banana/20 transition-colors"
          />
        </div>
        <button
          onClick={handleLeagueLookup}
          className="text-xs px-4 py-2 rounded-xl bg-banana text-black font-semibold hover:bg-banana-dark transition-colors"
        >
          Look Up
        </button>
        {leagueLookup && (
          <button
            onClick={clearLeagueLookup}
            className="text-xs px-3 py-2 rounded-xl bg-white/[0.06] text-white/50 hover:text-white/70 transition-colors"
          >
            Back to Global
          </button>
        )}
      </div>

      {/* League lookup results */}
      {leagueLookup && !playersMode && !finalsMode && (
        <div className="mb-6">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <h3 className="text-white font-semibold text-sm">{leagueLookupName || `League #${leagueInput.trim()}`}</h3>
              {leagueEntries.length > 0 && leagueEntries[0].leagueLevel && (() => {
                const lvl = String(leagueEntries[0].leagueLevel).toLowerCase();
                // jackhof must be checked FIRST — 'jackhof' contains 'hof'.
                const isJackHOF = lvl.includes('jackhof');
                const isJP = !isJackHOF && lvl.includes('jackpot');
                const isHOF = !isJackHOF && (lvl.includes('hof') || lvl.includes('hall'));
                return (
                  <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${
                    isJackHOF ? 'bg-jackpot/20 text-jackpot' : isJP ? 'bg-jackpot/20 text-jackpot' : isHOF ? 'bg-hof/20 text-hof' : 'bg-pro/20 text-pro'
                  }`}>
                    {isJackHOF ? 'JackHOF' : isJP ? 'Jackpot' : isHOF ? 'HOF' : 'Pro'}
                  </span>
                );
              })()}
            </div>
            {leagueEntries.length > 0 && onOpenLeagueDetail && (
              <button
                onClick={() => onOpenLeagueDetail(leagueLookup, { tab: 'board' })}
                className="flex items-center gap-1.5 text-[11px] text-white/50 hover:text-white/80 font-medium transition-colors bg-white/[0.04] hover:bg-white/[0.08] px-2.5 py-1.5 rounded-lg border border-white/[0.06]"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" /><rect x="3" y="14" width="7" height="7" /><rect x="14" y="14" width="7" height="7" />
                </svg>
                Draft Board
              </button>
            )}
          </div>
          {leagueLookupLoading && leagueEntries.length === 0 && (
            <div className="space-y-2">
              {Array.from({ length: 10 }).map((_, i) => (
                <div key={i} className="h-12 rounded-lg bg-white/[0.03] animate-pulse" />
              ))}
            </div>
          )}
          {!leagueLookupLoading && leagueEntries.length === 0 && (
            <div className="text-center py-8 rounded-xl border border-white/[0.04] bg-white/[0.02]">
              <p className="text-white/40 text-sm">League not found or no standings yet</p>
              <p className="text-white/25 text-xs mt-1">Check the league number and try again</p>
            </div>
          )}
          {leagueEntries.length > 0 && (
            <div className="rounded-xl border border-white/[0.06] overflow-hidden">
              <div className="grid grid-cols-[28px_1fr] sm:grid-cols-[36px_1fr_80px_80px] gap-2 px-3 sm:px-4 py-2.5 bg-white/[0.03] border-b border-white/[0.06]">
                <div className="text-[10px] uppercase tracking-wider text-white/30 font-medium">#</div>
                <div className="text-[10px] uppercase tracking-wider text-white/30 font-medium">Player</div>
                <div className={`hidden sm:block text-[10px] uppercase tracking-wider font-medium text-right ${sortField === 'WeekScore' ? 'text-white/70' : 'text-white/30'}`}>Weekly</div>
                <div className={`hidden sm:block text-[10px] uppercase tracking-wider font-medium text-right ${sortField === 'SeasonScore' ? 'text-white/70' : 'text-white/30'}`}>Season</div>
              </div>
              <div>
                {leagueEntries.map((entry, idx) => {
                  // Prize won from API — will be populated once season scoring is live
                  const prizeWon = Number((entry as Record<string, unknown>).prizeWon ?? 0);
                  return (
                  <React.Fragment key={idx}>
                    <div
                      onClick={() => onOpenLeagueDetail?.(leagueLookup, { wallet: entry.ownerWallet })}
                      className={`
                        grid grid-cols-[28px_1fr] sm:grid-cols-[36px_1fr_80px_80px] gap-2 px-3 sm:px-4 py-2.5 items-center transition-colors cursor-pointer
                        ${entry.isCurrentUser ? 'bg-banana/[0.08] hover:bg-banana/[0.12]' : 'hover:bg-white/[0.04]'}
                      `}
                    >
                      <div>
                        {entry.rank <= 2 ? (
                          <span className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold ${
                            entry.rank === 1 ? 'bg-banana text-black' :
                            'bg-white/80 text-black'
                          }`}>{entry.rank}</span>
                        ) : (
                          <span className="text-white/40 text-sm">{entry.rank}</span>
                        )}
                      </div>
                      <div className={`flex items-center gap-1.5 min-w-0 ${entry.isCurrentUser ? 'text-banana' : 'text-white/80'}`}>
                        <span className="text-sm font-medium truncate">
                          {entry.displayName}
                        </span>
                        {entry.isCurrentUser && <span className="text-[10px] text-banana/60 flex-shrink-0">(You)</span>}
                        {prizeWon > 0 && (
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-green-500/15 text-green-400 flex-shrink-0">${prizeWon}</span>
                        )}
                      </div>
                      <div className="hidden sm:block text-right text-white/50 text-sm">
                        {entry.weeklyScore > 0 ? formatScore(entry.weeklyScore) : <span className="text-white/15">—</span>}
                      </div>
                      <div className={`hidden sm:block text-right font-semibold text-sm ${entry.isCurrentUser ? 'text-banana' : 'text-white/70'}`}>
                        {entry.seasonScore > 0 ? formatScore(entry.seasonScore) : <span className="text-white/15">—</span>}
                      </div>
                    </div>

                    {/* Advance line between rank 2 and 3 */}
                    {entry.rank === 2 && leagueEntries.length > 2 && (
                      <div className="flex items-center gap-2 px-4 py-1.5">
                        <div className="flex-1 h-px bg-green-500/30" />
                        <span className="text-[9px] uppercase tracking-wider text-green-500/50 font-medium">Advance</span>
                        <div className="flex-1 h-px bg-green-500/30" />
                      </div>
                    )}
                  </React.Fragment>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Global leaderboard (hidden when viewing league lookup) */}
      {leagueLookup || playersMode || finalsMode ? null : <>

      {/* Loading skeleton */}
      {isValidating && (!entries || entries.length === 0) && (
        <div className="space-y-2">
          {Array.from({ length: 10 }).map((_, i) => (
            <div key={i} className="h-14 rounded-lg bg-white/[0.03] animate-pulse" />
          ))}
        </div>
      )}

      {/* Table */}
      {pageEntries.length > 0 && (
        <div className="rounded-xl border border-white/[0.06] overflow-hidden">
          {/* Header */}
          <div className={`${inPlayoffs ? 'grid grid-cols-[40px_1fr_80px] sm:grid-cols-[50px_1fr_100px] gap-2' : 'grid grid-cols-[40px_1fr_80px_80px] sm:grid-cols-[50px_1fr_100px_100px] gap-2'} px-4 py-3 bg-white/[0.03] border-b border-white/[0.06]`}>
            <div className="text-[10px] uppercase tracking-wider text-white/30 font-medium">#</div>
            <div className="text-[10px] uppercase tracking-wider text-white/30 font-medium">Player</div>
            <div className={`text-[10px] uppercase tracking-wider font-medium text-right ${sortField === 'WeekScore' ? 'text-white/70' : 'text-white/30'}`}>{inPlayoffs ? `Week ${queryWeek}` : 'Weekly'}</div>
            {!inPlayoffs && <div className={`text-[10px] uppercase tracking-wider font-medium text-right ${sortField === 'SeasonScore' ? 'text-white/70' : 'text-white/30'}`}>Season</div>}
          </div>

          {/* Rows */}
          <div className="divide-y divide-white/[0.04]">
            {pageEntries.map((entry, idx) => {
              // Row → that team's league pod (Standings tab, this team highlighted).
              const lg = rowLeague(entry);
              const clickable = !!lg && !!onOpenLeagueDetail;
              return (
              <div
                key={`${entry.rank}-${idx}`}
                onClick={clickable ? () => onOpenLeagueDetail!(lg!.id, { tab: 'standings', wallet: rowWallet(entry) || undefined, name: lg!.name, level: lg!.level }) : undefined}
                role={clickable ? 'button' : undefined}
                className={`
                  ${inPlayoffs ? 'grid grid-cols-[40px_1fr_80px] sm:grid-cols-[50px_1fr_100px] gap-2' : 'grid grid-cols-[40px_1fr_80px_80px] sm:grid-cols-[50px_1fr_100px_100px] gap-2'} px-4 py-3 items-center transition-colors
                  ${clickable ? 'cursor-pointer' : ''}
                  ${entry.isCurrentUser ? 'bg-banana/[0.08] hover:bg-banana/[0.12]' : 'hover:bg-white/[0.04]'}
                `}
              >
                {/* Rank */}
                <div>
                  {weeklyPrizeView && entry.rank <= 5 ? (
                    <span
                      className={`
                        w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold
                        ${entry.rank === 1 ? 'bg-banana text-black' : ''}
                        ${entry.rank === 2 ? (weeklyPrizeView ? 'bg-green-500 text-black' : 'bg-gray-400 text-black') : ''}
                        ${entry.rank === 3 ? (weeklyPrizeView ? 'bg-pink-400 text-black' : 'bg-orange-600 text-white') : ''}
                        ${entry.rank === 4 ? 'bg-sky-500 text-black' : ''}
                        ${entry.rank === 5 ? 'bg-orange-500 text-black' : ''}
                      `}
                    >
                      {entry.rank}
                    </span>
                  ) : (
                    <span className="text-white/50 text-sm">{entry.rank}</span>
                  )}
                </div>

                {/* Player — avatar from the same profile batch that supplies the name (default banana when unset) */}
                <div className="min-w-0 flex items-center gap-2">
                  {(() => { const w = rowWallet(entry); const u = w ? pageUsers[w.toLowerCase()] : undefined; return (
                    <AvatarWithBadge imageUrl={u?.imageUrl ?? null} alt={u?.displayName || 'player'} size={26} equippedBadge={u?.equippedBadge ?? null} ripeness={u?.ripeness ?? null} showBadge={false} useNextImage={false} />
                  ); })()}
                  <div className="min-w-0">
                  {/* Full name, never truncated (Boris 2026-09-21): pills sit beside it when there is room, else wrap under it. */}
                  <div className={`flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0 text-sm font-medium ${entry.isCurrentUser ? 'text-banana' : 'text-white'}`}>
                    <span className="break-words">
                      {(() => { const w = rowWallet(entry); if (w) return pageUsers[w.toLowerCase()]?.displayName || bananaPlaceholderName(w); return getTruncatedAccountName(String(entry.username || ''), '') ?? ''; })()}
                    </span>
                    {entry.isCurrentUser && <span className="shrink-0 text-[10px] text-banana/60">(You)</span>}
                    {weeklyPrizeView && entry.rank <= 5 && (
                      <span className="shrink-0 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-banana/15 text-banana">${WEEKLY_PRIZES[entry.rank - 1]}</span>
                    )}
                    {sortField === 'WeekScore' && (() => {
                      const left = (entry as { playersLeft?: string[] }).playersLeft ?? [];
                      if (!left.length) return null;
                      const rowKey = `${entry.rank}-${idx}`;
                      return (
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); setLeftOpen((cur) => (cur === rowKey ? null : rowKey)); }}
                          className={`shrink-0 whitespace-nowrap text-[10px] font-semibold px-1.5 py-0.5 rounded-full tabular-nums transition-colors ${leftOpen === rowKey ? 'bg-white/20 text-gray-200' : 'bg-white/10 text-gray-300 hover:text-gray-200'}`}
                        >
                          {left.length} left
                        </button>
                      );
                    })()}
                  </div>
                  {sortField === 'WeekScore' && leftOpen === `${entry.rank}-${idx}` && ((entry as { playersLeft?: string[] }).playersLeft ?? []).length > 0 && (
                    <p className="text-[11px] text-gray-300 break-words">{((entry as { playersLeft?: string[] }).playersLeft ?? []).join(' · ')}</p>
                  )}
                  {entry.teamName && (
                    <>
                    {/* Always two lines, same on phone and desktop (Boris 2026-12-15): "Team # · League #", then type + pod/finals tags under it. */}
                    <p className="text-white/55 text-xs break-words">{entry.teamName}</p>
                    <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                      {(() => { const t = levelTag(String((entry as { level?: string }).level ?? '')); return t ? <span className={`text-[10px] font-semibold px-1.5 py-px rounded-full ${t.cls}`}>{t.label}</span> : null; })()}
                      {(() => {
                        const pe = entry as { playoffStage?: string; playoffPod?: number; playoffRound?: number; cardId?: string };
                        if (pe.playoffStage === 'finals') return <span className="text-[10px] font-bold px-1.5 py-px rounded-full bg-banana text-black">Finals</span>;
                        if (!pe.playoffPod) return null;
                        return (
                          <button type="button" onClick={(e) => { e.stopPropagation(); setPodView({ round: pe.playoffRound ?? 1, pod: pe.playoffPod!, cardId: pe.cardId }); }} className="text-[10px] font-bold px-1.5 py-px rounded-full bg-banana/15 text-banana hover:bg-banana/25 whitespace-nowrap">
                            Pod #{pe.playoffPod} ›
                          </button>
                        );
                      })()}
                    </div>
                    </>
                  )}
                  </div>
                </div>

                {/* The column we're sorted by is the bold one (Boris 2026-09-21: in Weekly view the weekly score is what matters). */}
                <div className={`text-right text-sm ${sortField === 'WeekScore' ? `font-semibold ${entry.isCurrentUser ? 'text-banana' : 'text-white'}` : 'text-white/60'}`}>
                  {formatScore(entry.weeklyScore)}
                </div>
                {!inPlayoffs && (
                  <div className={`text-right text-sm ${sortField === 'SeasonScore' ? `font-semibold ${entry.isCurrentUser ? 'text-banana' : 'text-white'}` : 'text-white/60'}`}>
                    {formatScore(entry.seasonScore)}
                  </div>
                )}
              </div>
              );
            })}
          </div>
          {onOpenLeagueDetail && (
            <p className="text-white/25 text-[10px] text-center py-2 border-t border-white/[0.04]">Click a team to open its league</p>
          )}
        </div>
      )}

      {/* Empty state */}
      {!isValidating && pageEntries.length === 0 && (
        <div className="text-center py-12">
          <p className="text-white/40">No leaderboard data available</p>
          <p className="text-white/25 text-xs mt-1">Scores will appear once gameweek scoring completes</p>
        </div>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-2 mt-4">
          <button
            onClick={() => setPage(Math.max(0, page - 1))}
            disabled={page === 0}
            className="text-xs px-3 py-1.5 rounded-lg bg-white/[0.04] text-white/50 hover:bg-white/[0.08] disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
          >
            Prev
          </button>
          <span className="text-white/40 text-xs">
            {page + 1} / {totalPages}
          </span>
          <button
            onClick={() => setPage(Math.min(totalPages - 1, page + 1))}
            disabled={page >= totalPages - 1}
            className="text-xs px-3 py-1.5 rounded-lg bg-white/[0.04] text-white/50 hover:bg-white/[0.08] disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
          >
            Next
          </button>
        </div>
      )}

      </>}
    </div>
  );
}
