/**
 * GET /api/playoffs/players?gameweek=2026REG-15&v=… — Top Players for a pod round (AeroSpace's ask, 2026-12-21): one row
 * per person, ranked by how many of their teams are in an advancing spot. READ-ONLY over the published pod snapshots
 * (lib/playoffStandings), so it always agrees with the pods, and nothing about scoring or publishing depends on it.
 * Reads ~1 doc per pod once per scoring run per instance, then the CDN copy is shared by everyone.
 * `playoff_meta/topplayers { hide: [wallet] }` removes anyone who asks not to be listed.
 */
import { rateLimit, RATE_LIMITS } from '@/lib/rateLimit';
import { getSearchParam, json } from '@/lib/api/routeUtils';
import { getAdminFirestore, isFirestoreConfigured } from '@/lib/firebaseAdmin';
import { BOT_COLLECTION } from '@/lib/botMint';
import { currentGameweek } from '@/lib/season';
import { isPastRound, pastWildcards, readPodSnaps, readPointer, roundOf, scorerState, syncCfg, versionedCache } from '@/lib/playoffStandings';

export const dynamic = 'force-dynamic';

export interface TopPlayer { rank: number; owner: string; top: number; first: number; teams: number }
export interface TopPlayersData { v: string; round: number; gameweek: string; started: boolean; final: boolean; /** asked-for round has no pods yet, so this is the round before it */ previous: boolean; rows: TopPlayer[]; /** every listed person's [top 2 count, teams], no names: lets a viewer outside the list work out their own place */ counts: Array<[number, number]> }
const LIMIT = 25;
const memo = new Map<string, Omit<TopPlayersData, 'previous'>>();
let skipMemo: { at: number; ids: Set<string> } | null = null;

async function skipped(db: FirebaseFirestore.Firestore): Promise<Set<string>> {
  if (skipMemo && Date.now() - skipMemo.at < 30 * 60_000) return skipMemo.ids;
  const [house, cfg] = await Promise.all([db.collection(BOT_COLLECTION).select().get(), db.doc('playoff_meta/topplayers').get()]);
  const hide = (cfg.data() as { hide?: string[] } | undefined)?.hide ?? [];
  const ids = new Set([...house.docs.map((d) => d.id.toLowerCase()), ...hide.map((w) => String(w).toLowerCase())]);
  skipMemo = { at: Date.now(), ids };
  return ids;
}

export async function GET(req: Request) {
  const limited = rateLimit(req, RATE_LIMITS.general);
  if (limited) return limited;
  const short = { 'cache-control': 'public, max-age=30, s-maxage=60' };
  if (!isFirestoreConfigured()) return json(null, { status: 200, headers: short });
  const asked = getSearchParam(req, 'gameweek') || currentGameweek(); const wantV = getSearchParam(req, 'v') || '';
  if (!roundOf(asked)) return json(null, { status: 200, headers: short });
  const db = getAdminFirestore();
  let gameweek = asked; let ptr = await readPointer(db, asked); let previous = false;
  if (!ptr && roundOf(asked) === 2) { gameweek = asked.replace(/16$/, '15'); ptr = await readPointer(db, gameweek); previous = true; }
  if (!ptr) return json(null, { status: 200, headers: short });
  const past = gameweek !== currentGameweek();
  const st = past ? null : await scorerState(db, gameweek);
  const final = past || (!!st && !st.running && st.teamsLeft !== null && st.teamsLeft.size === 0);
  const wild = new Set((await isPastRound(db, gameweek)) ? await pastWildcards(db, gameweek) : final ? (await syncCfg(db)).wild : []);   // wildcards move on too, so a finished round counts them
  const key = `${gameweek}:${ptr.token}:${wild.size}`;
  let data = memo.get(key);
  if (!data) {
    const round = roundOf(gameweek);
    const [snaps, skip] = await Promise.all([readPodSnaps(db, gameweek, round, Array.from({ length: ptr.pods }, (_, i) => i + 1)), skipped(db)]);
    if (snaps.size !== ptr.pods) return json(null, { status: 200, headers: { 'cache-control': 'no-store' } });   // never publish a partial count
    const by = new Map<string, TopPlayer>(); let started = false;
    snaps.forEach((p) => { if (p.started) started = true; for (const r of p.rows) {
      const o = r.owner.toLowerCase(); if (!o || skip.has(o)) continue;
      const x = by.get(o) ?? { rank: 0, owner: o, top: 0, first: 0, teams: 0 };
      x.teams++; if (r.advancing || wild.has(r.cardId)) x.top++; if (p.started && r.rank === 1) x.first++; by.set(o, x);
    } });
    const all = Array.from(by.values()).sort((a, b) => b.top - a.top || b.first - a.first || b.teams - a.teams || a.owner.localeCompare(b.owner));
    const val = (x: TopPlayer) => (started ? x.top : x.teams);
    all.forEach((x, i) => { x.rank = i > 0 && val(all[i - 1]) === val(x) ? all[i - 1].rank : i + 1; });   // ties share a place
    data = { v: ptr.token, round, gameweek, started, final, rows: all.slice(0, LIMIT), counts: all.map((x) => [x.top, x.teams] as [number, number]) };
    memo.set(key, data); if (memo.size > 4) memo.delete(memo.keys().next().value as string);
  }
  return json({ ...data, final, previous }, { status: 200, headers: past ? { 'cache-control': 'public, max-age=60, s-maxage=300' } : wantV ? { 'cache-control': versionedCache(ptr.token === wantV) } : short });
}
