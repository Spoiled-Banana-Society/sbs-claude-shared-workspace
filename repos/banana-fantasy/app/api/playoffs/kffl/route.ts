/**
 * GET /api/playoffs/kffl — KFFL private playoff board: the top 3 of each KFFL league (18 teams), ranked by
 * CUMULATIVE points across Weeks 15–17, no eliminations. Scoreboard only (KFFL handles its own prizes).
 * PRIVATE: the caller must be signed in as an owner of a KFFL team (playoff_meta/2026.kffl.members) or an admin.
 * 1 meta read + 18 scored cards per started week, memoized 2 min per instance; never CDN-cached.
 */
import { rateLimit, RATE_LIMITS } from '@/lib/rateLimit';
import { ApiError } from '@/lib/api/errors';
import { json, jsonError } from '@/lib/api/routeUtils';
import { getAdminFirestore, isFirestoreConfigured } from '@/lib/firebaseAdmin';
import { getPrivyUser } from '@/lib/auth';
import { isWalletAdmin } from '@/lib/adminAllowlist';
import { currentWeekNumber } from '@/lib/season';
import { weekStatus } from '@/lib/playersLeft';
import { weekLineup } from '@/lib/weekLineup';
import type { LineupPlayer } from '@/lib/finals';

export const dynamic = 'force-dynamic';

export interface KfflRow { rank: number; cardId: string; token: string | null; owner: string; leagueName: string; place: number; weeks: number[]; total: number; /** players still to play this week; null = unknown */ left: number | null; lineup: LineupPlayer[] }
interface KfflMeta { name?: string; gameweeks?: string[]; teams?: Array<{ cardId: string; token: string | null; owner: string; leagueName: string; place: number; seasonPts: number }>; members?: string[] }
interface Board { name: string; gameweeks: string[]; started: boolean; /** week whose lineups are in the rows */ week: number; weekStarted: boolean; rows: KfflRow[] }

let memo: { at: number; members: Set<string>; board: Board } | null = null;
async function load(): Promise<{ members: Set<string>; board: Board } | null> {
  if (memo && Date.now() - memo.at < 2 * 60_000) return memo;
  const db = getAdminFirestore();
  const k = ((await db.doc('playoff_meta/2026').get()).data() as { kffl?: KfflMeta } | undefined)?.kffl;
  if (!k?.teams?.length) return null;
  const allWeeks = k.gameweeks ?? ['2026REG-15', '2026REG-16', '2026REG-17'];
  const nowWeek = currentWeekNumber();
  const weeks = allWeeks.filter((gw) => Number(gw.match(/(\d+)$/)?.[1] ?? 99) <= nowWeek);
  const perWeek = await Promise.all(weeks.map((gw) => db.getAll(...k.teams!.map((t) => db.collection(`draftTokenLeaderboard/${gw}/cards`).doc(t.cardId)), { fieldMask: gw === weeks[weeks.length - 1] ? ['ScoreWeek', 'Roster'] : ['ScoreWeek'] })));
  const lastGw = weeks[weeks.length - 1]; const last = perWeek[weeks.length - 1];
  const teamsLeft = lastGw ? (await weekStatus(db, lastGw)).teamsLeft : null;
  const rows = k.teams.map((t, i) => {
    const w = allWeeks.map((_, wi) => (perWeek[wi] ? Math.round(Number((perWeek[wi][i].data() as { ScoreWeek?: number } | undefined)?.ScoreWeek ?? 0) * 100) / 100 : 0));
    return { rank: 0, cardId: t.cardId, token: t.token, owner: t.owner, leagueName: t.leagueName, place: t.place, weeks: w, total: Math.round(w.reduce((a, b) => a + b, 0) * 100) / 100, seasonPts: t.seasonPts, ...weekLineup(last?.[i]?.data(), teamsLeft) };
  });
  // Before any points: list by regular-season points so the order is stable and sensible.
  rows.sort((a, b) => b.total - a.total || b.seasonPts - a.seasonPts);
  const out: KfflRow[] = rows.map(({ seasonPts: _s, ...r }, i) => ({ ...r, rank: i + 1 }));
  memo = { at: Date.now(), members: new Set((k.members ?? []).map((m) => m.toLowerCase())), board: { name: k.name ?? 'KFFL Playoffs', gameweeks: allWeeks, started: out.some((r) => r.total > 0), week: Number(lastGw?.match(/(\d+)$/)?.[1] ?? 0), weekStarted: (last ?? []).some((d) => Number((d.data() as { ScoreWeek?: number } | undefined)?.ScoreWeek ?? 0) > 0), rows: out } };
  return memo;
}

export async function GET(req: Request) {
  const limited = rateLimit(req, RATE_LIMITS.general);
  if (limited) return limited;
  if (!isFirestoreConfigured()) return jsonError('not configured', 503);
  try {
    const { walletAddress } = await getPrivyUser(req);
    const me = (walletAddress || '').toLowerCase();
    const data = await load();
    if (!data) return jsonError('not found', 404);
    if (!me || (!data.members.has(me) && !isWalletAdmin(me))) return jsonError('Forbidden', 403);
    return json(data.board, { status: 200, headers: { 'cache-control': 'private, no-store' } });
  } catch (err) {
    if (err instanceof ApiError) return jsonError(err.message, err.status);
    return jsonError('Unable to load', 503);
  }
}
