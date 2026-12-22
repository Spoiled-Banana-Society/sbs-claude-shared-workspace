'use client';

import { useEffect, useRef, useSyncExternalStore, type MutableRefObject } from 'react';

/**
 * The playoff score snapshot now in force, shared by every playoff screen (see lib/playoffStandings "ONE published
 * snapshot"). One tiny CDN-cached poll for the whole tab; screens add `v` to their requests and refetch together when
 * it changes, so a card, My Pods, the pod popup and the leaderboard can't disagree.
 *
 * Safety: `ready` turns true even when the check fails or times out (then `on` is false) — screens simply load the way
 * they did before. Once on, a failed poll keeps the last known version instead of flipping screens back and forth.
 *
 * Render-loop rule (CLAUDE.md): this is a module-level store with ONE interval; nothing here depends on Privy or on any
 * per-render callback, and components only receive stable scalars (ready / on / v).
 */
export interface ScoreVersion { ready: boolean; on: boolean; v: string | null; live: boolean; /** round being shown ('' = unknown) — a finished round stays up until the next pods exist */ gameweek: string; /** every game of that round is over */ final: boolean; /** cards moving on as wildcards (only once final) */ wild: string[] }
const NO_WILD: string[] = [];
const SERVER: ScoreVersion = { ready: false, on: false, v: null, live: false, gameweek: '', final: false, wild: NO_WILD };
let state: ScoreVersion = SERVER;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let inFlight = false; let lastPoll = 0;

function set(next: ScoreVersion) {
  if (next.ready === state.ready && next.on === state.on && next.v === state.v && next.live === state.live && next.gameweek === state.gameweek && next.final === state.final && next.wild.join() === state.wild.join()) return;
  state = next; listeners.forEach((l) => l());
}

async function poll() {
  if (inFlight || typeof window === 'undefined') return;
  inFlight = true; lastPoll = Date.now();
  const ctrl = new AbortController(); const kill = setTimeout(() => ctrl.abort(), 4000);
  try {
    const res = await fetch('/api/playoffs/version', { signal: ctrl.signal });
    if (!res.ok) throw new Error(String(res.status));
    const j = (await res.json()) as { on?: boolean; v?: string | null; live?: boolean; gameweek?: string; final?: boolean; wild?: string[] };
    const on = j.on === true && typeof j.v === 'string' && j.v.length > 0;
    set({ ready: true, on, v: on ? (j.v as string) : null, live: j.live === true, gameweek: on ? String(j.gameweek ?? '') : '', final: on && j.final === true, wild: on && Array.isArray(j.wild) ? j.wild : NO_WILD });
  } catch {
    if (!state.ready) set({ ...SERVER, ready: true });   // first check failed → old path
  } finally { clearTimeout(kill); inFlight = false; }
}

function tick() {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  // A game in progress: look every 20 s. Otherwise once a minute is plenty (the scorer runs hourly between games).
  if (Date.now() - lastPoll >= (state.live ? 20_000 : 60_000) - 500) void poll();
}
function onVisible() { if (document.visibilityState !== 'hidden' && Date.now() - lastPoll > 10_000) void poll(); }

function subscribe(l: () => void) {
  listeners.add(l);
  if (listeners.size === 1 && typeof window !== 'undefined') {
    void poll();
    timer = setInterval(tick, 10_000);
    document.addEventListener('visibilitychange', onVisible);
  }
  return () => {
    listeners.delete(l);
    if (listeners.size === 0) { if (timer) clearInterval(timer); timer = null; if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible); }
  };
}

export function useScoreVersion(): ScoreVersion {
  return useSyncExternalStore(subscribe, () => state, () => SERVER);
}

/** A screen got an answer for a different version than it asked for → re-check now so every screen catches up together. */
export function reportScoreVersion(got: string | null | undefined) {
  if (!state.on || !got || got === state.v) return;
  if (Date.now() - lastPoll > 3000) void poll();
}

/**
 * Refetch (keeping what's on screen meanwhile) whenever the version this screen last ASKED for isn't the one in force —
 * covers a new scoring run, the switch being turned on mid-session, and a first request that went out before the
 * version was known. `sent` is a ref the screen's fetcher stamps with the version it used ('' = none).
 * Call this AFTER the screen's useSWRLike so that hook's own fetch (which stamps `sent`) runs first — no double fetch.
 */
export function useRefetchOnScoreVersion(sv: ScoreVersion, mutate: () => Promise<void> | void, sent: MutableRefObject<string>) {
  const m = useRef(mutate); m.current = mutate;
  const want = sv.on && sv.v ? sv.v : '';
  useEffect(() => {
    if (want && sent.current !== want) void m.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want]);
}

/** Week number of the playoff round on screen: the held/published round once known, else the season clock's. */
export function shownWeek(sv: ScoreVersion, clockWeek: number): number { return Number(sv.gameweek.match(/(\d+)$/)?.[1] ?? 0) || clockWeek; }
/** What a finished round leads to, for "Round 1 final · … · Round 2 pods coming soon". */
export const nextUp = (week: number): string => (week === 15 ? 'Round 2 pods coming soon' : week === 16 ? 'Finals coming soon' : '');
