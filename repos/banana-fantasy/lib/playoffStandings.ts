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
import { currentGameweek } from '@/lib/season';
import { FINALS_GAMEWEEK, isFinalsWeek, type FinalsRow } from '@/lib/finals';

/** [round, pod, rank, score, advancing (1/0), pod started (1/0), players left (-1 = unknown)] — compact on purpose (≈2,700 teams in one doc). */
export type StandingTuple = [number, number, number, number, number, number, number?];
interface AliveLoad { at: number; checkedAt: number; scoredAt: number; live: boolean; docs: DocumentSnapshot[]; entries: Map<string, Record<string, unknown>>; teamsLeft: Set<string> | null; /** published-snapshot token this load matches ('' = not tied to one) */ token?: string }

const memo = new Map<string, AliveLoad>();
// Cost (2026-12-19): the alive load is ~5,500 reads. It used to repeat every 4 minutes whenever anyone was looking, even
// with no game on. Scores can only change when the scorer writes, so now: look at the scorer's marker at most once a
// minute (1 read) and reload only when it has moved (and its card writes have had 2 minutes to finish). Hard cap 30 min.
const CHECK_MS = 60_000; const SETTLE_MS = 120_000; const MAX_AGE_MS = 30 * 60_000;

export const roundOf = (gameweek: string): number => { const w = Number(gameweek.match(/(\d+)$/)?.[1] ?? 0); return w === 15 ? 1 : w === 16 ? 2 : 0; };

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

/** Field ownership: for every player, how many of the teams still alive in the playoffs have him. `teams` = alive teams counted.
 *  `leaders` = the one wallet with the most alive teams holding that player (ties have no leader). Server-side only: the API
 *  tells a viewer about their OWN lead and never says who leads otherwise (Boris 2026-12-23). */
export interface FieldOwnership { teams: number; counts: Record<string, number>; leaders?: Record<string, string> }

export function computeField(docs: DocumentSnapshot[], entries: Map<string, Record<string, unknown>>): FieldOwnership {
  const counts: Record<string, number> = {}; let teams = 0;
  const byOwner = new Map<string, Map<string, number>>();
  for (const d of docs) {
    const R = ((d.data() ?? {}) as { Roster?: Record<string, Array<{ PlayerId?: string }>> }).Roster ?? {};
    const seen = new Set<string>();
    for (const pos of ['QB', 'RB', 'WR', 'TE', 'DST']) for (const pl of R[pos] ?? []) { const k = String(pl?.PlayerId ?? '').toUpperCase().replace('-', ' ').trim(); if (k.includes(' ')) seen.add(k); }
    if (!seen.size) continue;
    teams++;
    const owner = String(entries.get(d.id)?.owner ?? '').toLowerCase();
    seen.forEach((k) => {
      counts[k] = (counts[k] ?? 0) + 1;
      if (!owner) return;
      const m = byOwner.get(k) ?? new Map<string, number>();
      m.set(owner, (m.get(owner) ?? 0) + 1);
      byOwner.set(k, m);
    });
  }
  const leaders: Record<string, string> = {};
  byOwner.forEach((m, k) => {
    let best = 0; let who = '';
    m.forEach((n, o) => { if (n > best) { best = n; who = o; } else if (n === best) who = ''; });
    if (who) leaders[k] = who;
  });
  return { teams, counts, leaders };
}

/**
 * Saved field ownership for a gameweek — ONE doc read. It only changes when teams are eliminated (rosters never change
 * mid-week), so a copy up to 6 hours old is fine; older or missing → rebuild from the alive load.
 */
export async function readField(db: Firestore, gameweek: string): Promise<FieldOwnership | null> {
  const snap = await db.doc(`playoff_meta/field-${gameweek}`).get();
  const saved = snap.data() as (FieldOwnership & { updatedAt?: unknown }) | undefined;
  if (saved?.counts && saved.leaders && saved.teams > 0 && Date.now() - toMs(saved.updatedAt) < 6 * 3600_000) return { teams: saved.teams, counts: saved.counts, leaders: saved.leaders };
  try { const a = await loadAlive(db, gameweek); const f = computeField(a.docs, a.entries); return f.teams ? f : null; } catch { return saved?.counts ? { teams: saved.teams, counts: saved.counts } : null; }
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
  const ents = await db.collection('playoff_entries').where('alive', '==', true).select('stage', 'r1Pod', 'r2Pod', 'r1Seed', 'r2Seed', 'owner', 'token', 'leagueName', 'level', 'via', 'regularSeasonPoints').get();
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
    if (Object.keys(teams).length && !(await syncCfg(db)).publish) await db.doc(`playoff_meta/standings-${gameweek}`).set({ gameweek, updatedAt: new Date().toISOString(), teams });
    const field = computeField(docs, entries);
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


/* ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 * ONE published snapshot per scoring run (Boris 2026-12-21: "same time in all places, no lags").
 *
 * Before: My Teams read a saved summary, the pod popup and My Pods each re-ranked from the raw cards, and every screen
 * had its own CDN copy on its own timer — so a card could say 3rd while the pod said 1st. Worse, the "wait 2 minutes
 * for the scorer" guess was too short (a run's writes were measured at up to ~133 s), so a summary could be built from
 * half-written scores.
 *
 * Now: the scorer stamps cron_heartbeats/espn-scorer.at only AFTER every card is written. That stamp is the version.
 * When it moves (and no newer run is in progress) the site ranks every pod ONCE and writes all pod snapshots + the
 * summary + the pointer in a single atomic batch. Every screen reads that snapshot and asks for it by version, so they
 * all change together. Controlled by playoff_meta/sync { publish, on, rev } — no deploy needed to turn it on or off;
 * with it off (or any snapshot missing) every screen uses its previous code path.
 * ──────────────────────────────────────────────────────────────────────────────────────────────────────────────── */
/** hold = keep every screen on this finished round until the next one is set up (the season clock rolls Tuesday 3 AM MST, before the new pods exist). wild = cards moving on as wildcards. */
export interface SyncCfg { publish: boolean; on: boolean; rev: number; hold: string; wild: string[]; /** finals scores re-checked: "Winning" becomes "Won" */ official: boolean }
let cfgMemo: { at: number; cfg: SyncCfg } | null = null;
export async function syncCfg(db: Firestore): Promise<SyncCfg> {
  if (cfgMemo && Date.now() - cfgMemo.at < 20_000) return cfgMemo.cfg;
  let cfg: SyncCfg = { publish: false, on: false, rev: 0, hold: '', wild: [], official: false };
  try { const x = (await db.doc('playoff_meta/sync').get()).data() as Partial<SyncCfg> | undefined; cfg = { publish: x?.publish === true, on: x?.on === true && x?.publish === true, rev: Number(x?.rev ?? 0) || 0, hold: typeof x?.hold === 'string' ? x.hold : '', wild: Array.isArray(x?.wild) ? x.wild.map(String) : [], official: x?.official === true }; } catch { /* off */ }
  cfgMemo = { at: Date.now(), cfg };
  return cfg;
}

/** The gameweek the playoff screens show: the clock's week, or the finished round being held until the next pods exist. */
export async function playoffGameweek(db: Firestore): Promise<string> {
  // The Finals stay up after Week 17: the season clock moves on to Week 18, the playoffs don't.
  const clock = currentGameweek(); const now = clock > FINALS_GAMEWEEK ? FINALS_GAMEWEEK : clock; const { hold } = await syncCfg(db);
  return roundOf(hold) && hold < now ? hold : now;
}

/** True once the playoff screens have moved on from this pod round (Round 1 after the Round 2 pods exist). */
export async function isPastRound(db: Firestore, gameweek: string): Promise<boolean> { return roundOf(gameweek) > 0 && gameweek < (await playoffGameweek(db)); }

/** Cards that moved on from a finished round as wildcards (saved for good by the pod advance; `sync.wild` is only for the held round). */
export async function pastWildcards(db: Firestore, gameweek: string): Promise<string[]> {
  const x = (await db.doc('playoff_meta/2026').get()).data() as Record<string, { wildcards?: unknown[] } | undefined> | undefined;
  return (x?.[`round${roundOf(gameweek)}Result`]?.wildcards ?? []).map(String);
}

/**
 * The leaderboard of a FINISHED round: everyone who played it (also the teams knocked out since) plus the teams that were
 * already in the finals then, with the pod they had in THAT round (null = already in the finals). Nothing here changes
 * once a round is over, so one load per instance is enough. Writes nothing.
 */
export interface PastRound { docs: DocumentSnapshot[]; pods: Map<string, number | null> }
const pastMemo = new Map<string, PastRound>();
export async function loadPastRound(db: Firestore, gameweek: string): Promise<PastRound> {
  const hit = pastMemo.get(gameweek); if (hit) return hit;
  const podKey = `r${roundOf(gameweek)}Pod`;
  const ents = await db.collection('playoff_entries').select('stage', 'r1Pod', 'r2Pod').get();
  const pods = new Map<string, number | null>();
  for (const e of ents.docs) { const pod = Number(e.get(podKey) ?? 0); if (pod) pods.set(e.id, pod); else if (e.get('stage') === 'finals') pods.set(e.id, null); }
  const ids = Array.from(pods.keys()); const docs: DocumentSnapshot[] = [];
  for (let i = 0; i < ids.length; i += 300) {
    const snaps = await db.getAll(...ids.slice(i, i + 300).map((id) => db.collection(`draftTokenLeaderboard/${gameweek}/cards`).doc(id)));
    for (const sn of snaps) if (sn.exists) docs.push(sn);
  }
  const out = { docs, pods }; pastMemo.set(gameweek, out); return out;
}

export interface ScorerState { /** ms of the last COMPLETED run for this gameweek (0 = none yet) */ doneAt: number; /** a newer run has started and not finished */ running: boolean; live: boolean; teamsLeft: Set<string> | null }
export async function scorerState(db: Firestore, gameweek: string): Promise<ScorerState> {
  const [hb, ws] = await Promise.all([db.doc('cron_heartbeats/espn-scorer').get(), weekStatus(db, gameweek)]);
  const h = (hb.data() ?? {}) as { at?: unknown; gameweek?: string };
  const doneAt = h.gameweek === gameweek ? toMs(h.at) : 0;
  // The scorer writes stats/{gw} (ws.scoredAt) at the START of a run and the heartbeat at the END.
  return { doneAt, running: !doneAt || ws.scoredAt > doneAt, live: ws.live, teamsLeft: ws.teamsLeft };
}
export const tokenOf = (doneAt: number, rev: number): string => `${doneAt}r${rev}`;

export interface PodSnapRow { cardId: string; token: string | null; teamNumber: string; owner: string; leagueName: string; level: string; seed: number; via: string; regularSeasonPoints: number; score: number; rank: number; advancing: boolean; left: number | null; lineup: Array<{ pos: string; player: string; score: number; toPlay?: boolean; teams?: number }> }
export interface PodSnap { v: string; round: number; pod: number; gameweek: string; started: boolean; advance: number; rows: PodSnapRow[] }
const ADVANCE = 2;

/** Every pod of the round, ranked exactly like /api/playoffs/pod (score, then slot-by-slot tiebreak, then seed). */
export function computePodSnaps(gameweek: string, docs: DocumentSnapshot[], entries: Map<string, Record<string, unknown>>, teamsLeft: Set<string> | null): Map<number, Omit<PodSnap, 'v'>> {
  const round = roundOf(gameweek); const out = new Map<number, Omit<PodSnap, 'v'>>();
  if (!round) return out;
  const podKey = round === 2 ? 'r2Pod' : 'r1Pod'; const seedKey = round === 2 ? 'r2Seed' : 'r1Seed'; const stage = `round${round}`;
  const cardOf = new Map(docs.map((d) => [d.id, d]));
  const pods = new Map<number, Array<PodSnapRow & { slots: number[] }>>();
  entries.forEach((e, id) => {
    if (e.stage !== stage) return;
    const pod = Number(e[podKey] ?? 0); if (!pod) return;
    const x = (cardOf.get(id)?.data() ?? {}) as { ScoreWeek?: number; Card?: { RealTokenId?: unknown }; Roster?: Record<string, Array<{ ScoreWeek?: number; PlayerId?: string; Team?: string }>> };
    const slots: number[] = []; const lineup: PodSnapRow['lineup'] = []; let left = 0;
    for (const pos of ['QB', 'RB', 'WR', 'TE', 'DST']) for (const pl of x.Roster?.[pos] ?? []) {
      const toPlay = !!teamsLeft && teamsLeft.has(rosterTeam(pl)); if (toPlay) left++;
      slots.push(Number(pl?.ScoreWeek ?? 0));
      lineup.push({ pos, player: String(pl?.PlayerId ?? '').replace('-', ' '), score: Math.round(Number(pl?.ScoreWeek ?? 0) * 100) / 100, ...(toPlay ? { toPlay: true } : {}) });
    }
    slots.sort((a, b) => b - a);
    const real = String(x.Card?.RealTokenId ?? '');
    const row = { cardId: id, token: e.token ? String(e.token) : null, teamNumber: /^\d+$/.test(real) ? real : (e.token ? String(e.token) : id), owner: String(e.owner ?? ''), leagueName: String(e.leagueName ?? ''), level: String(e.level ?? 'Pro'), seed: Number(e[seedKey] ?? 0), via: String(e.via ?? ''), regularSeasonPoints: Number(e.regularSeasonPoints ?? 0), score: Math.round(Number(x.ScoreWeek ?? 0) * 100) / 100, rank: 0, advancing: false, left: teamsLeft && cardOf.has(id) ? left : null, lineup, slots };
    const arr = pods.get(pod); if (arr) arr.push(row); else pods.set(pod, [row]);
  });
  pods.forEach((rows, pod) => {
    const held = new Map<string, number>();
    for (const r of rows) for (const pl of new Set(r.lineup.map((l) => l.player))) held.set(pl, (held.get(pl) ?? 0) + 1);
    for (const r of rows) for (const l of r.lineup) l.teams = held.get(l.player) ?? 1;
    rows.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      for (let i = 0; i < Math.max(a.slots.length, b.slots.length); i++) { const d = (b.slots[i] ?? 0) - (a.slots[i] ?? 0); if (d) return d; }
      return a.seed - b.seed;
    });
    const started = rows.some((r) => r.score > 0);
    out.set(pod, { round, pod, gameweek, started, advance: ADVANCE, rows: rows.map(({ slots: _s, ...r }, i) => ({ ...r, rank: i + 1, advancing: started && i < ADVANCE })) });
  });
  return out;
}

const snapId = (gameweek: string, round: number, pod: number) => `${gameweek}-r${round}-${pod}`;
async function freshLoad(db: Firestore, gameweek: string): Promise<AliveLoad> {
  const ws = await weekStatus(db, gameweek);
  const ents = await db.collection('playoff_entries').where('alive', '==', true).select('stage', 'r1Pod', 'r2Pod', 'r1Seed', 'r2Seed', 'owner', 'token', 'leagueName', 'level', 'via', 'regularSeasonPoints', 'hofTrack').get();
  const entries = new Map<string, Record<string, unknown>>(ents.docs.map((d) => [d.id, d.data() as Record<string, unknown>]));
  const ids = ents.docs.map((d) => d.id); const docs: DocumentSnapshot[] = [];
  for (let i = 0; i < ids.length; i += 300) for (const sn of await db.getAll(...ids.slice(i, i + 300).map((id) => db.collection(`draftTokenLeaderboard/${gameweek}/cards`).doc(id)))) if (sn.exists) docs.push(sn);
  return { at: Date.now(), checkedAt: Date.now(), scoredAt: ws.scoredAt, live: ws.live, docs, entries, teamsLeft: ws.teamsLeft, token: '' };
}

export interface LivePointer { token: string; doneAt: number; rev: number; publishedAt: string; pods: number; live: boolean }
export async function readPointer(db: Firestore, gameweek: string): Promise<LivePointer | null> {
  const x = (await db.doc(`playoff_meta/live-${gameweek}`).get()).data() as Partial<LivePointer> | undefined;
  return x?.token ? (x as LivePointer) : null;
}

/**
 * Publish the snapshot for the scorer's last completed run, if it isn't published yet. Safe to call from anywhere, any
 * number of times: a short lease lets one caller do the work, the batch is all-or-nothing, and nothing is written if a
 * newer run started while we were loading. Returns the pointer now in force (possibly the previous one).
 */
export async function publishIfNeeded(db: Firestore, gameweek: string): Promise<LivePointer | null> {
  const round = roundOf(gameweek); const cfg = await syncCfg(db);
  const cur = await readPointer(db, gameweek);
  const finals = isFinalsWeek(gameweek);
  if ((!round && !finals) || !cfg.publish) return cur;
  const st = await scorerState(db, gameweek);
  if (!st.doneAt || st.running) return cur;               // nothing complete yet, or a run is mid-write: keep the last one
  const want = tokenOf(st.doneAt, cfg.rev);
  if (cur?.token === want) return cur;
  const ref = db.doc(`playoff_meta/live-${gameweek}`);
  const mine = await db.runTransaction(async (tx) => {
    const x = (await tx.get(ref)).data() as { token?: string; lease?: { want?: string; until?: number } } | undefined;
    if (x?.token === want) return false;
    if (x?.lease?.want === want && Number(x.lease.until ?? 0) > Date.now()) return false;   // someone else is on it
    tx.set(ref, { lease: { want, until: Date.now() + 45_000 } }, { merge: true });
    return true;
  });
  if (!mine) return readPointer(db, gameweek);
  const load = await freshLoad(db, gameweek);
  const after = await scorerState(db, gameweek);
  if (after.running || after.doneAt !== st.doneAt) return cur;   // a new run began while loading — those cards may be mixed; try again next time
  if (finals) return publishFinals(db, gameweek, load, want, { doneAt: st.doneAt, rev: cfg.rev, live: after.live }, cur);
  const snaps = computePodSnaps(gameweek, load.docs, load.entries, load.teamsLeft);
  if (!snaps.size) return cur;
  const teams: Record<string, StandingTuple> = {};
  snaps.forEach((p) => { for (const r of p.rows) teams[r.cardId] = [p.round, p.pod, r.rank, r.score, r.advancing ? 1 : 0, p.started ? 1 : 0, r.left ?? -1]; });
  const now = new Date().toISOString();
  const pointer: LivePointer = { token: want, doneAt: st.doneAt, rev: cfg.rev, publishedAt: now, pods: snaps.size, live: after.live };
  const batch = db.batch();
  snaps.forEach((p, pod) => batch.set(db.doc(`playoff_snap/${snapId(gameweek, round, pod)}`), { v: want, round, pod, gameweek, started: p.started, advance: p.advance, json: JSON.stringify(p.rows) }));
  batch.set(db.doc(`playoff_meta/standings-${gameweek}`), { gameweek, updatedAt: now, v: want, teams });
  batch.set(ref, pointer);                                // replaces the lease
  await batch.commit();
  load.token = want; memo.set(gameweek, load);
  return pointer;
}

/* ── The Finals: one board of 155, published the same way as the pods (same version, one atomic batch). ── */
const finalsRef = (db: Firestore, gameweek: string) => db.doc(`playoff_snap/${gameweek}-finals`);

/** Every finals team, best score first; ties go to the published slot-by-slot tiebreak, then regular-season points. */
export function computeFinals(docs: DocumentSnapshot[], entries: Map<string, Record<string, unknown>>, teamsLeft: Set<string> | null, prevRank?: Map<string, number>): { started: boolean; rows: FinalsRow[] } {
  const cardOf = new Map(docs.map((d) => [d.id, d])); const held = new Map<string, number>();
  const list: Array<FinalsRow & { slots: number[]; reg: number }> = [];
  entries.forEach((e, id) => {
    if (e.stage !== 'finals') return;
    const x = (cardOf.get(id)?.data() ?? {}) as { ScoreWeek?: number; Card?: { RealTokenId?: unknown }; Roster?: Record<string, Array<{ ScoreWeek?: number; PlayerId?: string; Team?: string; IsUsedInCardScore?: boolean }>> };
    const slots: number[] = []; const lineup: FinalsRow['lineup'] = []; let left = 0;
    for (const pos of ['QB', 'RB', 'WR', 'TE', 'DST']) for (const pl of x.Roster?.[pos] ?? []) {
      const toPlay = !!teamsLeft && teamsLeft.has(rosterTeam(pl)); if (toPlay) left++;
      slots.push(Number(pl?.ScoreWeek ?? 0));
      lineup.push({ pos, player: String(pl?.PlayerId ?? '').replace('-', ' '), score: Math.round(Number(pl?.ScoreWeek ?? 0) * 100) / 100, ...(toPlay ? { toPlay: true } : {}), ...(pl?.IsUsedInCardScore ? { used: true } : {}) });
    }
    for (const p of new Set(lineup.map((l) => l.player))) held.set(p, (held.get(p) ?? 0) + 1);
    slots.sort((a, b) => b - a);
    const real = String(x.Card?.RealTokenId ?? '');
    list.push({ cardId: id, teamNumber: /^\d+$/.test(real) ? real : (e.token ? String(e.token) : id), owner: String(e.owner ?? '').toLowerCase(), leagueName: String(e.leagueName ?? ''), level: String(e.level ?? 'Pro'), rank: 0, score: Math.round(Number(x.ScoreWeek ?? 0) * 100) / 100, left: teamsLeft ? left : null, move: 0, hof: e.hofTrack === true, lineup, slots, reg: Number(e.regularSeasonPoints ?? 0) });
  });
  for (const r of list) for (const l of r.lineup) l.own = Math.round(((held.get(l.player) ?? 0) / Math.max(1, list.length)) * 100);
  list.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    for (let i = 0; i < Math.max(a.slots.length, b.slots.length); i++) { const d = (b.slots[i] ?? 0) - (a.slots[i] ?? 0); if (d) return d; }
    return b.reg - a.reg || a.cardId.localeCompare(b.cardId, undefined, { numeric: true });
  });
  const started = list.some((r) => r.score > 0);
  return { started, rows: list.map(({ slots: _s, reg: _r, ...r }, i) => { const was = prevRank?.get(r.cardId); return { ...r, rank: i + 1, move: started && was ? was - (i + 1) : 0 }; }) };
}

async function publishFinals(db: Firestore, gameweek: string, load: AliveLoad, want: string, run: { doneAt: number; rev: number; live: boolean }, cur: LivePointer | null): Promise<LivePointer | null> {
  const before = await readFinals(db, gameweek);
  const f = computeFinals(load.docs, load.entries, load.teamsLeft, before?.started ? new Map(before.rows.map((r) => [r.cardId, r.rank])) : undefined);
  if (!f.rows.length) return cur;                         // teams not moved in yet
  const games = ((await db.doc(`stats/${gameweek}`).get()).data() as { games?: Array<{ date?: string }> } | undefined)?.games ?? [];
  const startsAt = games.map((g) => String(g.date ?? '')).filter(Boolean).sort()[0] ?? null;
  const teams: Record<string, StandingTuple> = {};
  for (const r of f.rows) teams[r.cardId] = [3, 0, r.rank, r.score, 1, f.started ? 1 : 0, r.left ?? -1];
  const now = new Date().toISOString();
  const pointer: LivePointer = { token: want, doneAt: run.doneAt, rev: run.rev, publishedAt: now, pods: 0, live: run.live };
  const batch = db.batch();
  batch.set(finalsRef(db, gameweek), { v: want, gameweek, started: f.started, startsAt, json: JSON.stringify(f.rows) });
  batch.set(db.doc(`playoff_meta/standings-${gameweek}`), { gameweek, updatedAt: now, v: want, teams });
  batch.set(db.doc(`playoff_meta/live-${gameweek}`), pointer);   // replaces the lease
  await batch.commit();
  load.token = want; memo.set(gameweek, load);
  return pointer;
}

/** The published finals board (one doc read), or null when nothing is published yet. */
export async function readFinals(db: Firestore, gameweek: string): Promise<{ v: string; gameweek: string; started: boolean; startsAt: string | null; rows: FinalsRow[] } | null> {
  const x = (await finalsRef(db, gameweek).get()).data() as { v?: string; started?: boolean; startsAt?: string | null; json?: string } | undefined;
  if (!x?.v || !x.json) return null;
  try { return { v: x.v, gameweek, started: x.started === true, startsAt: x.startsAt ?? null, rows: JSON.parse(x.json) as FinalsRow[] }; } catch { return null; }
}

export async function readPodSnaps(db: Firestore, gameweek: string, round: number, pods: number[]): Promise<Map<number, PodSnap>> {
  const out = new Map<number, PodSnap>();
  for (let i = 0; i < pods.length; i += 300) {
    const snaps = await db.getAll(...pods.slice(i, i + 300).map((p) => db.doc(`playoff_snap/${snapId(gameweek, round, p)}`)));
    for (const s of snaps) { const x = s.data() as (Omit<PodSnap, 'rows'> & { json?: string }) | undefined; if (!x?.json) continue; try { out.set(x.pod, { v: x.v, round: x.round, pod: x.pod, gameweek: x.gameweek, started: x.started, advance: x.advance, rows: JSON.parse(x.json) as PodSnapRow[] }); } catch { /* skip a bad doc → caller falls back */ } }
  }
  return out;
}

/** The saved summary together with the snapshot token it belongs to (null when publishing is off / nothing published). */
export async function readPublishedStandings(db: Firestore, gameweek: string): Promise<{ v: string; teams: Record<string, StandingTuple> } | null> {
  const x = (await db.doc(`playoff_meta/standings-${gameweek}`).get()).data() as { v?: string; teams?: Record<string, StandingTuple> } | undefined;
  return x?.v && x.teams ? { v: x.v, teams: x.teams } : null;
}

/** Alive cards matching a published token (leaderboard). Reuses this instance's copy when it is that exact version. */
export async function loadAliveAt(db: Firestore, gameweek: string, token: string): Promise<AliveLoad> {
  const hit = memo.get(gameweek);
  if (hit && hit.token === token) return hit;
  const load = await freshLoad(db, gameweek);
  const [st, cfg] = await Promise.all([scorerState(db, gameweek), syncCfg(db)]);
  load.token = !st.running && st.doneAt ? tokenOf(st.doneAt, cfg.rev) : '';
  // A finished round's cards never change again and the scorer has moved on, so its published version is this load's version
  // (without this, every request for a held round would reload ~5,500 docs).
  if (!load.token && gameweek !== currentGameweek() && (await readPointer(db, gameweek))?.token === token) load.token = token;
  memo.set(gameweek, load);
  return load;
}

/** Cache header for a request that named a snapshot version: keep it only when the answer IS that version. */
export function versionedCache(match: boolean): string {
  return match ? 'public, max-age=30, s-maxage=300' : 'public, max-age=0, s-maxage=5';
}
