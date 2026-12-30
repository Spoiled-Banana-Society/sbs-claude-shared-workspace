'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useSWRLike } from '@/hooks/useSWRLike';
import { fetchJson } from '@/lib/appApiClient';
import { useScoreVersion, useRefetchOnScoreVersion, reportScoreVersion } from '@/hooks/useScoreVersion';
import type { PlayoffEntry } from '@/app/api/playoffs/mine/route';
import type { PlayoffPodRow } from '@/app/api/playoffs/pod/route';
import type { FinalsData } from '@/lib/finals';

export interface PlayoffBest { rank: number; of: number; score: number; leagueName: string }
interface MineResponse { live: boolean; entries: PlayoffEntry[]; kffl?: boolean; best?: PlayoffBest | null; v?: string }
export interface PlayoffLookup {
  /** True only once the server confirmed playoffs exist AND this wallet's list loaded — never guess "eliminated" before that. */
  ready: boolean;
  /** Viewer owns a KFFL team (or is an admin) → show the private KFFL Playoffs board button. */
  kffl: boolean;
  entries: PlayoffEntry[];
  /** The viewer's top-scoring team this round and its rank among all alive teams (null before scores or outside pod rounds). */
  best: PlayoffBest | null;
  /** Find a team's playoff entry by its token / card id, falling back to its regular-season league. */
  find: (tokenOrCardId: string | undefined | null, leagueId: string | undefined | null) => PlayoffEntry | null;
}

/** The viewer's teams that made the playoffs. One CDN-cached fetch per wallet; no polling. */
export function usePlayoffEntries(wallet: string | undefined | null, heldTokens?: string[], heldReady = true): PlayoffLookup {
  const w = (wallet || '').toLowerCase();
  // Tokens the page knows this wallet holds on-chain — lets a just-bought playoff team attach to its new owner right away.
  const held = useMemo(() => Array.from(new Set((heldTokens ?? []).filter((t) => /^\d{1,11}$/.test(t)))).sort().slice(0, 500).join(','), [heldTokens]);
  // Snapshot version (shared by all playoff screens): wait for the one tiny check, then ask for that version.
  const sv = useScoreVersion(); const sent = useRef('');
  const q = useSWRLike<MineResponse | null>(
    w && heldReady && sv.ready ? `playoffs-mine:${w}:${held || '0'}` : null,
    ({ signal }) => { sent.current = sv.on && sv.v ? sv.v : ''; return fetchJson<MineResponse>('/api/playoffs/mine', { signal, query: { wallet: w, ...(held ? { tokens: held } : {}), ...(sv.on && sv.v ? { v: sv.v } : {}) } }).then((r) => { reportScoreVersion(r?.v); return r; }); },
    // Wait for the page's card list before asking, so this stays ONE request per visit (asking first without the
    // tokens and again with them would double it).
    { enabled: !!w && heldReady && sv.ready, fallbackData: null, revalidateOnFocus: false },
  );
  useRefetchOnScoreVersion(sv, q.mutate, sent);
  return useMemo(() => {
    const data = q.data;
    const entries = data?.entries ?? [];
    const byId = new Map<string, PlayoffEntry>();
    const byLeague = new Map<string, PlayoffEntry[]>();
    for (const e of entries) {
      byId.set(e.cardId, e);
      if (e.token) byId.set(e.token, e);
      if (e.leagueId) byLeague.set(e.leagueId, [...(byLeague.get(e.leagueId) ?? []), e]);
    }
    return {
      ready: !!data?.live,
      kffl: !!data?.kffl,
      entries,
      best: data?.best ?? null,
      find: (id, leagueId) => {
        if (id && byId.has(String(id))) return byId.get(String(id)) ?? null;
        // No usable id on the row (unlinked promo seat): fall back to the league, only when unambiguous.
        const l = leagueId ? byLeague.get(String(leagueId).split('::')[0]) : undefined;
        if (l && l.length === 1) {
          // Also fall back when the ENTRY has no real token on it (seat linked to its token after the playoffs were
          // built — the row then carries a token the entry never had; 28 such teams showed "Eliminated", 12/15).
          const entryHasRealToken = !!l[0].token && /^\d{1,11}$/.test(l[0].token);
          if (!id || !/^\d+$/.test(String(id)) || !entryHasRealToken) return l[0];
        }
        return null;
      },
    };
  }, [q.data]);
}

export interface PlayoffPodData { round: number; pod: number; gameweek: string; started: boolean; advance: number; rows: PlayoffPodRow[]; v?: string; /** a finished round: always final */ past?: boolean; /** finished round: teams that moved on as wildcards */ wild?: string[] }
export function usePlayoffPod(round: number | null, pod: number | null): { data: PlayoffPodData | null; loading: boolean } {
  const sv = useScoreVersion(); const sent = useRef('');
  const key = round && pod && sv.ready ? `playoffs-pod:${round}:${pod}` : null;
  const [waiting, setWaiting] = useState(true);   // a failed first load tries again instead of staying on the skeleton
  const q = useSWRLike<PlayoffPodData | null>(
    key,
    ({ signal }) => { sent.current = sv.on && sv.v ? sv.v : ''; return fetchJson<PlayoffPodData>('/api/playoffs/pod', { signal, query: { round: String(round), pod: String(pod), ...(sv.on && sv.v ? { v: sv.v } : {}) } }).then((r) => { reportScoreVersion(r?.v); return r; }); },
    { enabled: !!key, fallbackData: null, revalidateOnFocus: true, refreshInterval: waiting ? 6_000 : 0 },
  );
  useEffect(() => { setWaiting(!q.data); }, [q.data]);
  useRefetchOnScoreVersion(sv, q.mutate, sent);
  return { data: q.data ?? null, loading: !!key && !q.data };
}

/** The Finals board: all 155 teams, one shared CDN copy, moving together with every other playoff screen. */
export function useFinals(): { data: FinalsData | null; loading: boolean; live: boolean; final: boolean } {
  const sv = useScoreVersion(); const sent = useRef('');
  const key = sv.ready ? 'playoffs-finals' : null;
  const [waiting, setWaiting] = useState(true);   // nothing to show yet (slow or failed load): keep the skeleton and try again
  const q = useSWRLike<FinalsData | null>(
    key,
    ({ signal }) => { sent.current = sv.on && sv.v ? sv.v : ''; return fetchJson<FinalsData | null>('/api/playoffs/finals', { signal, query: { ...(sv.on && sv.v ? { v: sv.v } : {}) } }).then((r) => { reportScoreVersion(r?.v); return r; }); },
    { enabled: !!key, fallbackData: null, revalidateOnFocus: true, refreshInterval: waiting ? 8_000 : 0 },
  );
  useEffect(() => { setWaiting(!q.data); }, [q.data]);
  useRefetchOnScoreVersion(sv, q.mutate, sent);
  return { data: q.data ?? null, loading: !q.data, live: sv.live, final: sv.final };
}

export type { MyPod, MyPodTeam } from '@/app/api/playoffs/mypods/route';
import type { MyPod as MyPodT } from '@/app/api/playoffs/mypods/route';
/** Every pod the viewer has a team in, with each team's standing. Fetched only while the My Pods view is open. */
export function useMyPods(wallet: string | undefined | null, enabled: boolean): { pods: MyPodT[] | null; loading: boolean } {
  const w = (wallet || '').toLowerCase();
  const sv = useScoreVersion(); const sent = useRef('');
  const key = w && enabled && sv.ready ? `playoffs-mypods:${w}` : null;
  const q = useSWRLike<{ pods: MyPodT[]; v?: string } | null>(
    key,
    ({ signal }) => { sent.current = sv.on && sv.v ? sv.v : ''; return fetchJson<{ pods: MyPodT[]; v?: string }>('/api/playoffs/mypods', { signal, query: { wallet: w, ...(sv.on && sv.v ? { v: sv.v } : {}) } }).then((r) => { reportScoreVersion(r?.v); return r; }); },
    { enabled: !!key, fallbackData: null, revalidateOnFocus: true },
  );
  useRefetchOnScoreVersion(sv, q.mutate, sent);
  return { pods: q.data?.pods ?? null, loading: !!key && !q.data };
}
