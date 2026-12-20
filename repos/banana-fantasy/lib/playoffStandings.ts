/**
 * Live pod standings for the current playoff round, shared by the Playoffs leaderboard and My Teams.
 *
 * The leaderboard already loads every alive team's scored card every few minutes; pod places are computed from that
 * same load and saved as ONE small summary doc (`playoff_meta/standings-{gameweek}`), so My Teams can show
 * "Pod 2nd of 10" by reading a single document instead of loading pods itself (Boris 2026-12-17).
 * Ranking is identical to /api/playoffs/pod: this round's score, then the published slot-by-slot tiebreak, then seed.
 */
import type { Firestore, DocumentSnapshot } from 'firebase-admin/firestore';
import { rosterTeam, weekStatus } from '@/lib/playersLeft';

/** [round, pod, rank, score, advancing (1/0), pod started (1/0), players left (-1 = unknown)] — compact on purpose (≈2,700 teams in one doc). */
export type StandingTuple = [number, number, number, number, number, number, number?];
interface AliveLoad { at: number; checkedAt: number; scoredAt: number; live: boolean; docs: DocumentSnapshot[]; entries: Map<string, Record<string, unknown>>; teamsLeft: Set<string> | null }

const memo = new Map<string, AliveLoad>();
// Cost (2026-12-19): the alive load is ~5,500 reads. It used to repeat every 4 minutes whenever anyone was looking, even
// with no game on. Scores can only change when the scorer writes, so now: look at the scorer's marker at most once a
// minute (1 read) and reload only when it has moved (and its card writes have had 2 minutes to finish). Hard cap 30 min.
const CHECK_MS = 60_000; const SETTLE_MS = 120_000; const MAX_AGE_MS = 30 * 60_000;

const roundOf = (gameweek: string): number => { const w = Number(gameweek.match(/(\d+)$/)?.[1] ?? 0); return w === 15 ? 1 : w === 16 ? 2 : 0; };

export function computeStandings(gameweek: string, docs: DocumentSnapshot[], entries: Map<string, Record<string, unknown>>, teamsLeft: Set<string> | null = null): Record<string, StandingTuple> {
  const round = roundOf(gameweek);
  if (!round) return {};
  const podKey = round === 2 ? 'r2Pod' : 'r1Pod'; const seedKey = round === 2 ? 'r2Seed' : 'r1Seed'; const stage = `round${round}`;
  const pods = new Map<number, Array<{ id: string; score: number; slots: number[]; seed: number; left: number }>>();
  for (const d of docs) {
    const e = entries.get(d.id);
    if (!e || e.stage !== stage) continue;
    const pod = Number(e[podKey] ?? 0);
    if (!pod) continue;
    const x = (d.data() ?? {}) as { ScoreWeek?: number; Roster?: Record<string, Array<{ ScoreWeek?: number; Team?: string; PlayerId?: string }>> };
    const slots: number[] = []; let left = teamsLeft ? 0 : -1;
    for (const pos of ['QB', 'RB', 'WR', 'TE', 'DST']) for (const pl of x.Roster?.[pos] ?? []) { slots.push(Number(pl?.ScoreWeek ?? 0)); if (teamsLeft && teamsLeft.has(rosterTeam(pl))) left++; }
    slots.sort((a, b) => b - a);
    const row = { id: d.id, score: Math.round(Number(x.ScoreWeek ?? 0) * 100) / 100, slots, seed: Number(e[seedKey] ?? 0), left };
    const arr = pods.get(pod); if (arr) arr.push(row); else pods.set(pod, [row]);
  }
  const out: Record<string, StandingTuple> = {};
  pods.forEach((rows, pod) => {
    rows.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      for (let i = 0; i < Math.max(a.slots.length, b.slots.length); i++) { const d = (b.slots[i] ?? 0) - (a.slots[i] ?? 0); if (d) return d; }
      return a.seed - b.seed;
    });
    const started = rows.some((r) => r.score > 0) ? 1 : 0;
    rows.forEach((r, i) => { out[r.id] = [round, pod, i + 1, r.score, started && i < 2 ? 1 : 0, started, r.left]; });
  });
  return out;
}

/**
 * Every pod team's roster for the round: cardId → [pod, ...players] ("CAR RB1"). Powers "Root for / against" versus the
 * other teams in YOUR pods (Boris 2026-12-20). Saved as ONE JSON string — as a Firestore map it would exceed the
 * per-document index-entry limit. Rosters never change inside a round, so a day-old copy is exact.
 */
export type PodRosters = Record<string, [number, ...string[]]>;
export function computePodRosters(gameweek: string, docs: DocumentSnapshot[], entries: Map<string, Record<string, unknown>>): PodRosters {
  const round = roundOf(gameweek); const out: PodRosters = {};
  if (!round) return out;
  const podKey = round === 2 ? 'r2Pod' : 'r1Pod'; const stage = `round${round}`;
  for (const d of docs) {
    const e = entries.get(d.id);
    if (!e || e.stage !== stage) continue;
    const pod = Number(e[podKey] ?? 0);
    if (!pod) continue;
    const R = ((d.data() ?? {}) as { Roster?: Record<string, Array<{ PlayerId?: string }>> }).Roster ?? {};
    const players = new Set<string>();
    for (const pos of ['QB', 'RB', 'WR', 'TE', 'DST']) for (const pl of R[pos] ?? []) { const k = String(pl?.PlayerId ?? '').toUpperCase().replace('-', ' ').trim(); if (k.includes(' ')) players.add(k); }
    if (players.size) out[d.id] = [pod, ...Array.from(players)];
  }
  return out;
}
const podRostersSavedAt = new Map<string, number>();
async function savePodRosters(db: Firestore, gameweek: string, r: PodRosters): Promise<void> {
  if (!Object.keys(r).length) return;
  await db.doc(`playoff_meta/podrosters-${gameweek}`).set({ gameweek, updatedAt: new Date().toISOString(), json: JSON.stringify(r) });
  podRostersSavedAt.set(gameweek, Date.now());
}
/** Saved pod rosters for a pod round (null in the finals / regular season). Normally ONE doc read. */
export async function readPodRosters(db: Firestore, gameweek: string): Promise<PodRosters | null> {
  if (!roundOf(gameweek)) return null;
  const saved = (await db.doc(`playoff_meta/podrosters-${gameweek}`).get()).data() as { json?: string; updatedAt?: unknown } | undefined;
  if (saved?.json && Date.now() - toMs(saved.updatedAt) < 24 * 3600_000) { try { return JSON.parse(saved.json) as PodRosters; } catch { /* rebuild below */ } }
  try { const a = await loadAlive(db, gameweek); const r = computePodRosters(gameweek, a.docs, a.entries); await savePodRosters(db, gameweek, r); return Object.keys(r).length ? r : null; }
  catch { try { return saved?.json ? JSON.parse(saved.json) as PodRosters : null; } catch { return null; } }
}

/** Field ownership: for every player, how many of the teams still alive in the playoffs have him. `teams` = alive teams counted. */
export interface FieldOwnership { teams: number; counts: Record<string, number> }

export function computeField(docs: DocumentSnapshot[]): FieldOwnership {
  const counts: Record<string, number> = {}; let teams = 0;
  for (const d of docs) {
    const R = ((d.data() ?? {}) as { Roster?: Record<string, Array<{ PlayerId?: string }>> }).Roster ?? {};
    const seen = new Set<string>();
    for (const pos of ['QB', 'RB', 'WR', 'TE', 'DST']) for (const pl of R[pos] ?? []) { const k = String(pl?.PlayerId ?? '').toUpperCase().replace('-', ' ').trim(); if (k.includes(' ')) seen.add(k); }
    if (!seen.size) continue;
    teams++;
    seen.forEach((k) => { counts[k] = (counts[k] ?? 0) + 1; });
  }
  return { teams, counts };
}

/**
 * Saved field ownership for a gameweek — ONE doc read. It only changes when teams are eliminated (rosters never change
 * mid-week), so a copy up to 6 hours old is fine; older or missing → rebuild from the alive load.
 */
export async function readField(db: Firestore, gameweek: string): Promise<FieldOwnership | null> {
  const snap = await db.doc(`playoff_meta/field-${gameweek}`).get();
  const saved = snap.data() as (FieldOwnership & { updatedAt?: unknown }) | undefined;
  if (saved?.counts && saved.teams > 0 && Date.now() - toMs(saved.updatedAt) < 6 * 3600_000) return { teams: saved.teams, counts: saved.counts };
  try { const a = await loadAlive(db, gameweek); const f = computeField(a.docs); return f.teams ? f : null; } catch { return saved?.counts ? { teams: saved.teams, counts: saved.counts } : null; }
}

/** Alive teams' scored cards + their playoff entries for a gameweek. Memoized 4 min per instance; saves the standings summary on each fresh load. */
export async function loadAlive(db: Firestore, gameweek: string): Promise<AliveLoad> {
  const hit = memo.get(gameweek);
  if (hit && Date.now() - hit.checkedAt < CHECK_MS) return hit;
  const ws = await weekStatus(db, gameweek);
  const settled = Date.now() - ws.scoredAt > SETTLE_MS;
  if (hit) {
    hit.checkedAt = Date.now();
    const unchanged = ws.scoredAt <= hit.scoredAt;
    if ((unchanged || !settled) && Date.now() - hit.at < MAX_AGE_MS) { if (unchanged) { hit.teamsLeft = ws.teamsLeft; hit.live = ws.live; } return hit; }
  }
  const ents = await db.collection('playoff_entries').where('alive', '==', true).select('stage', 'r1Pod', 'r2Pod', 'r1Seed', 'r2Seed').get();
  const entries = new Map<string, Record<string, unknown>>(ents.docs.map((d) => [d.id, d.data() as Record<string, unknown>]));
  const ids = ents.docs.map((d) => d.id);
  const docs: DocumentSnapshot[] = [];
  for (let i = 0; i < ids.length; i += 300) {
    const snaps = await db.getAll(...ids.slice(i, i + 300).map((id) => db.collection(`draftTokenLeaderboard/${gameweek}/cards`).doc(id)));
    for (const sn of snaps) if (sn.exists) docs.push(sn);
  }
  const teamsLeft = ws.teamsLeft;
  // If the scorer is mid-write, remember an older marker so the next check after it settles reloads the full pass.
  const load: AliveLoad = { at: Date.now(), checkedAt: Date.now(), scoredAt: settled ? ws.scoredAt : 0, live: ws.live, docs, entries, teamsLeft };
  memo.set(gameweek, load);
  if (memo.size > 6) memo.delete(memo.keys().next().value as string);
  try {
    const teams = computeStandings(gameweek, docs, entries, teamsLeft);
    if (Object.keys(teams).length) await db.doc(`playoff_meta/standings-${gameweek}`).set({ gameweek, updatedAt: new Date().toISOString(), teams });
    const field = computeField(docs);
    if (field.teams) await db.doc(`playoff_meta/field-${gameweek}`).set({ gameweek, updatedAt: new Date().toISOString(), ...field });
    // Keep the pod-roster copy warm from the load we already did (at most twice a day per instance — rosters don't change mid-round).
    if (Date.now() - (podRostersSavedAt.get(gameweek) ?? 0) > 12 * 3600_000) await savePodRosters(db, gameweek, computePodRosters(gameweek, docs, entries));
  } catch { /* summary is a convenience; the leaderboard itself never depends on it */ }
  return load;
}

function toMs(v: unknown): number { if (!v) return 0; const d = (v as { toDate?: () => Date }).toDate ? (v as { toDate: () => Date }).toDate() : new Date(String(v)); const t = d.getTime(); return Number.isFinite(t) ? t : 0; }

/**
 * The saved pod standings for a gameweek ({} outside rounds 1–2). Normally ONE doc read. If the scorer has written newer
 * scores than the summary (and nobody has loaded the leaderboard since), it refreshes the summary itself.
 */
export async function readStandings(db: Firestore, gameweek: string): Promise<Record<string, StandingTuple>> {
  if (!roundOf(gameweek)) return {};
  const [sum, stats] = await Promise.all([db.doc(`playoff_meta/standings-${gameweek}`).get(), db.doc(`stats/${gameweek}`).get()]);
  const saved = sum.data() as { updatedAt?: unknown; teams?: Record<string, StandingTuple> } | undefined;
  const savedAt = toMs(saved?.updatedAt); const scoredAt = toMs((stats.data() as { updatedAt?: unknown } | undefined)?.updatedAt);
  const fresh = !!saved?.teams && (savedAt >= scoredAt || Date.now() - savedAt < 3 * 60_000);
  if (fresh) return saved!.teams!;
  try { const a = await loadAlive(db, gameweek); return computeStandings(gameweek, a.docs, a.entries, a.teamsLeft); } catch { return saved?.teams ?? {}; }
}
