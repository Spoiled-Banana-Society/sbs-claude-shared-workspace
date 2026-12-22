/**
 * GET /api/playoffs/alive — where every team that still has something to play for stands, for the marketplace tags
 * (esparks1111's ask, 2026-12-22). { on, teams: { token: [stage, pod, hofRace] } }: stage 2 = finals, 1 = pod round,
 * 0 = out of the pods but still in the HOF race. A drafted team that isn't listed is out. One shared answer for everyone:
 * ~700 reads only when the playoffs move on (sync rev/hold changes) or every 6 hours per instance, never per card or per viewer.
 */
import { rateLimit, RATE_LIMITS } from '@/lib/rateLimit';
import { json } from '@/lib/api/routeUtils';
import { getAdminFirestore, isFirestoreConfigured } from '@/lib/firebaseAdmin';
import { playoffGameweek, roundOf, syncCfg } from '@/lib/playoffStandings';

export const dynamic = 'force-dynamic';

export type AliveTuple = [number, number, number];
export interface AliveMap { on: boolean; round: number; teams: Record<string, AliveTuple> }
let memo: { key: string; at: number; data: AliveMap } | null = null;

export async function GET(req: Request) {
  const limited = rateLimit(req, RATE_LIMITS.general);
  if (limited) return limited;
  const off: AliveMap = { on: false, round: 0, teams: {} };
  if (!isFirestoreConfigured()) return json(off, { status: 200, headers: { 'cache-control': 'no-store' } });
  try {
    const db = getAdminFirestore(); const [gameweek, cfg] = await Promise.all([playoffGameweek(db), syncCfg(db)]);
    const key = `${gameweek}:${cfg.rev}:${cfg.hold}`;
    if (!memo || memo.key !== key || Date.now() - memo.at > 6 * 3600_000) {
      const col = db.collection('playoff_entries'); const f = ['stage', 'alive', 'token', 'r1Pod', 'r2Pod', 'hofTrack'] as const;
      const [alive, hof] = await Promise.all([col.where('alive', '==', true).select(...f).get(), col.where('hofTrack', '==', true).select(...f).get()]);
      const teams: Record<string, AliveTuple> = {};
      for (const d of [...hof.docs, ...alive.docs]) {
        const x = d.data() as { stage?: string; alive?: boolean; token?: string; r1Pod?: number; r2Pod?: number; hofTrack?: boolean };
        const on = x.alive === true; const stage = !on ? 0 : x.stage === 'finals' ? 2 : 1;
        teams[String(x.token || d.id)] = [stage, stage === 1 ? Number((x.stage === 'round2' ? x.r2Pod : x.r1Pod) ?? 0) : 0, x.hofTrack ? 1 : 0];
      }
      memo = { key, at: Date.now(), data: { on: alive.size > 0, round: roundOf(gameweek), teams } };
    }
    return json(memo.data, { status: 200, headers: { 'cache-control': 'public, max-age=120, s-maxage=900, stale-while-revalidate=300' } });
  } catch {
    return json(off, { status: 200, headers: { 'cache-control': 'no-store' } });   // unknown → no tags, never a wrong "out"
  }
}
