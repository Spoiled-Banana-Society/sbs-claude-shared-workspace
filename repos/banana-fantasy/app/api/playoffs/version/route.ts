/**
 * GET /api/playoffs/version — the playoff score snapshot now in force (see lib/playoffStandings "ONE published snapshot").
 * Every playoff screen polls this one tiny shared answer and asks for its data by that version, so they all change
 * together. Also the place where a newly finished scoring run gets published. { on:false } → screens use their old path.
 */
import { rateLimit, RATE_LIMITS } from '@/lib/rateLimit';
import { json } from '@/lib/api/routeUtils';
import { getAdminFirestore, isFirestoreConfigured } from '@/lib/firebaseAdmin';
import { currentGameweek } from '@/lib/season';
import { isFinalsWeek } from '@/lib/finals';
import { playoffGameweek, publishIfNeeded, roundOf, scorerState, syncCfg } from '@/lib/playoffStandings';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const limited = rateLimit(req, RATE_LIMITS.general);
  if (limited) return limited;
  const headers = { 'cache-control': 'public, max-age=10, s-maxage=15, stale-while-revalidate=30' };
  const off = { on: false, v: null as string | null, live: false, gameweek: '' };
  if (!isFirestoreConfigured()) return json(off, { status: 200, headers });
  try {
    const db = getAdminFirestore(); const gameweek = await playoffGameweek(db);
    if (!roundOf(gameweek) && !isFinalsWeek(gameweek)) return json({ ...off, gameweek }, { status: 200, headers });
    const cfg = await syncCfg(db);
    if (!cfg.publish) return json({ ...off, gameweek }, { status: 200, headers });
    const p = await publishIfNeeded(db, gameweek);
    // final = every game of this round is over and its last scores are the ones published.
    const past = gameweek !== currentGameweek(); const st = p?.token && !p.live ? await scorerState(db, gameweek) : null;
    const final = !!st && st.teamsLeft !== null && st.teamsLeft.size === 0 && (past || (!st.running && p?.doneAt === st.doneAt));
    return json({ on: cfg.on && !!p?.token, v: p?.token ?? null, live: !!p?.live, gameweek, publishedAt: p?.publishedAt ?? null, final, ...(final && cfg.wild.length ? { wild: cfg.wild } : {}) }, { status: 200, headers });
  } catch {
    return json(off, { status: 200, headers });   // any trouble → screens fall back to their previous path
  }
}
