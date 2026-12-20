/**
 * "N left" = roster players whose NFL team still has a game this week that isn't final. The scorer writes the week's
 * games + states to stats/{gameweek}. Shared by the leaderboard-style pills in pods, My Pods and My Teams.
 */
import type { Firestore } from 'firebase-admin/firestore';

// Rosters say WAS, the scorer's game list says WSH (2026-09-22: Washington picks were never counted as "left").
const TEAM_ALIAS: Record<string, string> = { WAS: 'WSH', JAC: 'JAX', LA: 'LAR', STL: 'LAR', SD: 'LAC', OAK: 'LV' };
export const normTeam = (t: string): string => { const u = String(t ?? '').trim().toUpperCase(); return TEAM_ALIAS[u] ?? u; };

/** NFL teams with a game not yet final this gameweek; null when the week's game list isn't written yet (→ show no pills). */
export async function teamsLeftFor(db: Firestore, gameweek: string): Promise<Set<string> | null> {
  try {
    const st = (await db.collection('stats').doc(gameweek).get()).data() as { games?: Array<{ name?: string; state?: string }> } | undefined;
    if (!st?.games?.length) return null;
    const left = new Set<string>();
    for (const g of st.games) if (g.state !== 'post') for (const t of String(g.name ?? '').split(/\s*(?:@|vs\.?)\s*/i)) if (t.trim()) left.add(normTeam(t));
    return left;
  } catch { return null; }
}

export interface WeekStatus { teamsLeft: Set<string> | null; live: boolean; scoredAt: number }

/** One read of stats/{gameweek}: teams still to play, whether a game is in progress, and when the scorer last wrote. */
export async function weekStatus(db: Firestore, gameweek: string): Promise<WeekStatus> {
  try {
    const st = (await db.collection('stats').doc(gameweek).get()).data() as { updatedAt?: unknown; games?: Array<{ name?: string; state?: string }> } | undefined;
    const t = st?.updatedAt ? new Date(String((st.updatedAt as { toDate?: () => Date }).toDate ? (st.updatedAt as { toDate: () => Date }).toDate().toISOString() : st.updatedAt)).getTime() : 0;
    if (!st?.games?.length) return { teamsLeft: null, live: false, scoredAt: Number.isFinite(t) ? t : 0 };
    const left = new Set<string>(); let live = false;
    for (const g of st.games) { if (g.state === 'in') live = true; if (g.state !== 'post') for (const x of String(g.name ?? '').split(/\s*(?:@|vs\.?)\s*/i)) if (x.trim()) left.add(normTeam(x)); }
    return { teamsLeft: left, live, scoredAt: Number.isFinite(t) ? t : 0 };
  } catch { return { teamsLeft: null, live: false, scoredAt: 0 }; }
}

/**
 * Cache header for playoff score screens. Scores only move while a game is being played, so when none is in progress the
 * shared copy is kept 15 minutes instead of 5 (cost, 2026-12-19) — players see the same numbers either way.
 */
export function scoreCacheControl(live: boolean): string {
  return live ? 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' : 'public, max-age=120, s-maxage=900, stale-while-revalidate=300';
}

/** Team of a roster entry: explicit Team, else the part of the PlayerId before the dash ("LAR-WR1" → LAR). */
export const rosterTeam = (p: { Team?: unknown; PlayerId?: unknown } | null | undefined): string => normTeam(String(p?.Team || String(p?.PlayerId ?? '').split('-')[0] || ''));
