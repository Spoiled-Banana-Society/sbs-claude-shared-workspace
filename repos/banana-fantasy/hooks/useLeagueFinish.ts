import { useEffect, useState } from 'react';

/**
 * Every team's final regular-season place and points (after Week 14), as paid out. The engine keeps re-ranking leagues through the
 * playoff weeks, so its "league rank" stopped matching the real finish (found 2026-12-30: 5,195 teams differed).
 * One small static file from the CDN, loaded once per visit: no function call, no database read.
 * Each row is one league: ten "id:points" cells in finishing order, "id|id:points" when a card has two ids.
 */
export interface LeagueFinish { place: number; points: number }
let cache: Promise<Map<string, LeagueFinish>> | null = null;
function load(): Promise<Map<string, LeagueFinish>> {
  cache ??= fetch('/data/league-finish-2026.json')
    .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json() as Promise<string[]>; })
    .then((rows) => { const m = new Map<string, LeagueFinish>(); for (const row of rows) row.split(',').forEach((cell, i) => { const [ids, pts] = cell.split(':'); for (const id of ids.split('|')) if (id) m.set(id, { place: i + 1, points: Number(pts) || 0 }); }); return m; })
    .catch((e) => { cache = null; throw e; });
  return cache;
}

/** null until loaded (or off): callers keep showing what they had. */
export function useLeagueFinish(enabled: boolean): Map<string, LeagueFinish> | null {
  const [m, setM] = useState<Map<string, LeagueFinish> | null>(null);
  useEffect(() => { if (!enabled) return; let on = true; load().then((x) => { if (on) setM(x); }).catch(() => { /* keep the engine's number */ }); return () => { on = false; }; }, [enabled]);
  return m;
}
