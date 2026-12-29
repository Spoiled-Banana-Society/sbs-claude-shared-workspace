/**
 * GET /api/playoffs/hof — Hall of Fame bonus track: the 1st-place team of every HOF / JackHOF league, ranked by
 * CUMULATIVE points across Weeks 15–17 (top 3 win $3,000 / $1,200 / $800). 1 meta read + 114 entries + up to
 * 114 scored cards per started week; CDN-cached 5 min.
 */
import { rateLimit, RATE_LIMITS } from '@/lib/rateLimit';
import { json, jsonError } from '@/lib/api/routeUtils';
import { getAdminFirestore, isFirestoreConfigured } from '@/lib/firebaseAdmin';
import { currentWeekNumber } from '@/lib/season';
import { rosterTeam, weekStatus } from '@/lib/playersLeft';
import type { LineupPlayer } from '@/lib/finals';

export const dynamic = 'force-dynamic';

export interface HofTrackRow { rank: number; cardId: string; token: string | null; owner: string; leagueName: string; level: string; weeks: number[]; total: number; /** also one of the 155 finals teams */ finals: boolean; /** players still to play this week; null = unknown */ left: number | null; lineup: LineupPlayer[] }
const HOF_TRACK_PRIZES = [3000, 1200, 800];

export async function GET(req: Request) {
  const limited = rateLimit(req, RATE_LIMITS.general);
  if (limited) return limited;
  if (!isFirestoreConfigured()) return jsonError('not configured', 503);
  const db = getAdminFirestore();
  const meta = (await db.doc('playoff_meta/2026').get()).data() as { hofTrackCards?: string[]; hofTrackGameweeks?: string[] } | undefined;
  const headers = { 'cache-control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' };
  if (!meta?.hofTrackCards?.length) return json({ live: false, gameweeks: [], rows: [] }, { status: 200, headers });
  const ids = meta.hofTrackCards.map(String);
  const allWeeks = meta.hofTrackGameweeks ?? ['2026REG-15', '2026REG-16', '2026REG-17'];
  const nowWeek = currentWeekNumber();
  const weeks = allWeeks.filter((gw) => Number(gw.match(/(\d+)$/)?.[1] ?? 99) <= nowWeek);
  const [entries, ...perWeek] = await Promise.all([
    db.getAll(...ids.map((id) => db.collection('playoff_entries').doc(id))),
    ...weeks.map((gw) => db.getAll(...ids.map((id) => db.collection(`draftTokenLeaderboard/${gw}/cards`).doc(id)), { fieldMask: gw === weeks[weeks.length - 1] ? ['ScoreWeek', 'Roster'] : ['ScoreWeek'] })),
  ]);
  const lastGw = weeks[weeks.length - 1]; const last = perWeek[weeks.length - 1];
  const teamsLeft = lastGw ? (await weekStatus(db, lastGw)).teamsLeft : null;
  // This week's lineup (the newest week's card docs are already loaded above; one extra read for the game list).
  const lineupOf = (i: number): { left: number | null; lineup: LineupPlayer[] } => {
    const R = (last?.[i]?.data() as { Roster?: Record<string, Array<{ ScoreWeek?: number; PlayerId?: string; Team?: string; IsUsedInCardScore?: boolean }>> } | undefined)?.Roster ?? {};
    const lineup: LineupPlayer[] = []; let left = 0;
    for (const pos of ['QB', 'RB', 'WR', 'TE', 'DST']) for (const p of R[pos] ?? []) {
      const toPlay = !!teamsLeft && teamsLeft.has(rosterTeam(p)); if (toPlay) left++;
      lineup.push({ pos, player: String(p?.PlayerId ?? '').replace('-', ' '), score: Math.round(Number(p?.ScoreWeek ?? 0) * 100) / 100, ...(toPlay ? { toPlay: true } : {}), ...(p?.IsUsedInCardScore ? { used: true } : {}) });
    }
    return { left: teamsLeft ? left : null, lineup };
  };
  const rows = entries.map((e, i) => {
    const x = (e.data() ?? {}) as Record<string, unknown>;
    const w = allWeeks.map((_, wi) => (perWeek[wi] ? Math.round(Number((perWeek[wi][i].data() as { ScoreWeek?: number } | undefined)?.ScoreWeek ?? 0) * 100) / 100 : 0));
    return { rank: 0, cardId: e.id, token: x.token ? String(x.token) : null, owner: String(x.owner ?? ''), leagueName: String(x.leagueName ?? ''), level: String(x.level ?? ''), weeks: w, total: Math.round(w.reduce((a, b) => a + b, 0) * 100) / 100, seasonPts: Number(x.regularSeasonPoints ?? 0), finals: x.stage === 'finals', ...lineupOf(i) };
  });
  // Before any points: list by regular-season points so the order is stable and sensible.
  rows.sort((a, b) => b.total - a.total || b.seasonPts - a.seasonPts);
  const out: HofTrackRow[] = rows.map(({ seasonPts: _s, ...r }, i) => ({ ...r, rank: i + 1 }));
  return json({ live: true, gameweeks: allWeeks, week: Number(lastGw?.match(/(\d+)$/)?.[1] ?? 0), weekStarted: (last ?? []).some((d) => Number((d.data() as { ScoreWeek?: number } | undefined)?.ScoreWeek ?? 0) > 0), started: out.some((r) => r.total > 0), prizes: HOF_TRACK_PRIZES, rows: out }, { status: 200, headers });
}
