/**
 * GET /api/playoffs/pod?round=1&pod=47 — the 10 teams in a playoff pod with this round's score (single-week score,
 * every team starts at 0). Reads 1 pod doc + 10 entries + 10 scored cards; CDN-cached 5 min per pod.
 * Ties: highest single-slot score, then the next highest (published tiebreak), then seed.
 */
import { rateLimit, RATE_LIMITS } from '@/lib/rateLimit';
import { getSearchParam, json, jsonError } from '@/lib/api/routeUtils';
import { getAdminFirestore, isFirestoreConfigured } from '@/lib/firebaseAdmin';
import { rosterTeam, scoreCacheControl, weekStatus } from '@/lib/playersLeft';
import { isPastRound, pastWildcards, readPodSnaps, versionedCache } from '@/lib/playoffStandings';
import { gameweekString } from '@/lib/season';

export const dynamic = 'force-dynamic';

export interface PlayoffPodRow { cardId: string; token: string | null; owner: string; leagueName: string; level: string; seed: number; via: string; regularSeasonPoints: number; score: number; rank: number; advancing: boolean; /** players still to play this week; null = unknown */ left: number | null; lineup: Array<{ pos: string; player: string; score: number; toPlay?: boolean; /** how many of the pod's teams have this player (1 = only this team) */ teams?: number }> }

export async function GET(req: Request) {
  const limited = rateLimit(req, RATE_LIMITS.general);
  if (limited) return limited;
  if (!isFirestoreConfigured()) return jsonError('not configured', 503);
  const round = Number(getSearchParam(req, 'round') || 1);
  const pod = Number(getSearchParam(req, 'pod') || 0);
  if (![1, 2].includes(round) || !Number.isInteger(pod) || pod < 1 || pod > 999) return jsonError('round and pod required', 400);
  const db = getAdminFirestore();
  // Snapshot path: the request names a version → answer from the published pod snapshot (one read), the same data every
  // other screen is showing. Anything missing → fall through to the direct calculation below.
  const v = getSearchParam(req, 'v') || '';
  // A finished round (Round 1 once Round 2 is on): always its last published snapshot, marked final, with who moved on as a wildcard.
  try {
    const roundGw = gameweekString(14 + round);
    if (await isPastRound(db, roundGw)) {
      const [snaps, wild] = await Promise.all([readPodSnaps(db, roundGw, round, [pod]), pastWildcards(db, roundGw)]); const snap = snaps.get(pod);
      if (snap && snap.rows.length) return json({ round, pod, gameweek: snap.gameweek, started: snap.started, advance: snap.advance, rows: snap.rows, past: true, wild: wild.filter((id) => snap.rows.some((r) => r.cardId === id)) }, { status: 200, headers: { 'cache-control': 'public, max-age=300, s-maxage=3600' } });
    }
  } catch { /* fall through */ }
  if (v) {
    try {
      const snap = (await readPodSnaps(db, gameweekString(14 + round), round, [pod])).get(pod);
      if (snap && snap.rows.length) return json({ round, pod, gameweek: snap.gameweek, started: snap.started, advance: snap.advance, rows: snap.rows, v: snap.v }, { status: 200, headers: { 'cache-control': versionedCache(snap.v === v) } });
    } catch { /* fall back */ }
  }
  const podDoc = await db.doc(`playoff_pods/2026-r${round}-${pod}`).get();
  if (!podDoc.exists) return jsonError('pod not found', 404);
  const p = podDoc.data() as { cards?: string[]; gameweek?: string; advance?: number };
  const ids = (p.cards ?? []).map(String);
  const gw = String(p.gameweek ?? '');
  const [entries, scored] = await Promise.all([
    db.getAll(...ids.map((id) => db.collection('playoff_entries').doc(id))),
    db.getAll(...ids.map((id) => db.collection(`draftTokenLeaderboard/${gw}/cards`).doc(id))),
  ]);
  const ws = await weekStatus(db, gw); const teamsLeft = ws.teamsLeft;
  const scoreOf = new Map<string, { score: number; slots: number[]; left: number | null; lineup: Array<{ pos: string; player: string; score: number; toPlay?: boolean }> }>();
  for (const s of scored) {
    const x = (s.data() ?? {}) as { ScoreWeek?: number; Roster?: Record<string, Array<{ ScoreWeek?: number; PlayerId?: string; Team?: string }>> };
    const slots: number[] = []; const lineup: Array<{ pos: string; player: string; score: number; toPlay?: boolean }> = []; let left = 0;
    for (const pos of ['QB', 'RB', 'WR', 'TE', 'DST']) for (const pl of x.Roster?.[pos] ?? []) { const sc = Math.round(Number(pl?.ScoreWeek ?? 0) * 100) / 100; slots.push(Number(pl?.ScoreWeek ?? 0)); const toPlay = !!teamsLeft && teamsLeft.has(rosterTeam(pl)); if (toPlay) left++; lineup.push({ pos, player: String(pl?.PlayerId ?? '').replace('-', ' '), score: sc, ...(toPlay ? { toPlay: true } : {}) }); }
    slots.sort((a, b) => b - a);
    scoreOf.set(s.id, { score: Math.round(Number(x.ScoreWeek ?? 0) * 100) / 100, slots, left: teamsLeft ? left : null, lineup });
  }
  // How many teams in this pod hold each player: a shared player scores the same for all of them (can't separate
  // them); a player only one team has is where that team gains or loses ground. Free — the ten lineups are already loaded.
  const held = new Map<string, number>();
  scoreOf.forEach((v) => { for (const pl of new Set(v.lineup.map((l) => l.player))) held.set(pl, (held.get(pl) ?? 0) + 1); });
  scoreOf.forEach((v) => { for (const l of v.lineup as Array<{ player: string; teams?: number }>) l.teams = held.get(l.player) ?? 1; });
  const seedKey = round === 2 ? 'r2Seed' : 'r1Seed';
  const rows = entries.map((e) => {
    const x = (e.data() ?? {}) as Record<string, unknown>;
    const sc = scoreOf.get(e.id) ?? { score: 0, slots: [], left: null, lineup: [] as Array<{ pos: string; player: string; score: number; toPlay?: boolean; teams?: number }> };
    return { cardId: e.id, token: x.token ? String(x.token) : null, owner: String(x.owner ?? ''), leagueName: String(x.leagueName ?? ''), level: String(x.level ?? 'Pro'), seed: Number(x[seedKey] ?? 0), via: String(x.via ?? ''), regularSeasonPoints: Number(x.regularSeasonPoints ?? 0), score: sc.score, slots: sc.slots, left: sc.left, lineup: sc.lineup };
  });
  rows.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    for (let i = 0; i < Math.max(a.slots.length, b.slots.length); i++) { const d = (b.slots[i] ?? 0) - (a.slots[i] ?? 0); if (d) return d; }
    return a.seed - b.seed;
  });
  const started = rows.some((r) => r.score > 0);
  const advance = Number(p.advance ?? 2);
  const out: PlayoffPodRow[] = rows.map(({ slots: _slots, ...r }, i) => ({ ...r, rank: i + 1, advancing: started && i < advance }));
  return json({ round, pod, gameweek: gw, started, advance, rows: out }, { status: 200, headers: { 'cache-control': scoreCacheControl(ws.live) } });
}
