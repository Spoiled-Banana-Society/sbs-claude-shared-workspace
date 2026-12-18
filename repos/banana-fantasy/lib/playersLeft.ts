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

/** Team of a roster entry: explicit Team, else the part of the PlayerId before the dash ("LAR-WR1" → LAR). */
export const rosterTeam = (p: { Team?: unknown; PlayerId?: unknown } | null | undefined): string => normTeam(String(p?.Team || String(p?.PlayerId ?? '').split('-')[0] || ''));
