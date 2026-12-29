/**
 * GET /api/playoffs/finals — the Finals board: all 155 teams with place, score, players left and lineup. One doc read of
 * the published snapshot (see lib/playoffStandings), the same version every other playoff screen shows. Same answer for
 * everyone (no wallet in the URL), so the CDN serves nearly all of it.
 */
import { rateLimit, RATE_LIMITS } from '@/lib/rateLimit';
import { getSearchParam, json } from '@/lib/api/routeUtils';
import { getAdminFirestore, isFirestoreConfigured } from '@/lib/firebaseAdmin';
import { FINALS_GAMEWEEK } from '@/lib/finals';
import { readFinals, syncCfg, versionedCache } from '@/lib/playoffStandings';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const limited = rateLimit(req, RATE_LIMITS.general);
  if (limited) return limited;
  const short = { 'cache-control': 'public, max-age=0, s-maxage=20' };
  if (!isFirestoreConfigured()) return json(null, { status: 200, headers: short });
  const db = getAdminFirestore(); const want = getSearchParam(req, 'v') || '';
  const [f, cfg] = await Promise.all([readFinals(db, FINALS_GAMEWEEK), syncCfg(db)]);
  if (!f) return json(null, { status: 200, headers: short });
  return json({ ...f, official: cfg.official }, { status: 200, headers: want ? { 'cache-control': versionedCache(f.v === want) } : short });
}
