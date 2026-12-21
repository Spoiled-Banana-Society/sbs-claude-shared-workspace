/**
 * GET /api/playoffs/mypods?wallet=0x… — every playoff pod this owner has a team in, with where each team stands
 * (rank in pod, this round's score, the 2nd/3rd-place scores = the cut line). Powers "My Pods" on My Teams so a
 * multi-team owner doesn't have to open each card. Ranking matches /api/playoffs/pod exactly (score, then the
 * published slot-by-slot tiebreak, then seed). Reads: 1 query + per pod (1 pod doc + 10 entries + 10 scored cards);
 * CDN-cached 5 min per wallet.
 */
import { rateLimit, RATE_LIMITS } from '@/lib/rateLimit';
import { getSearchParam, json } from '@/lib/api/routeUtils';
import { getAdminFirestore, isFirestoreConfigured } from '@/lib/firebaseAdmin';
import { rosterTeam, teamsLeftFor } from '@/lib/playersLeft';
import { readPodSnaps, versionedCache } from '@/lib/playoffStandings';
import { gameweekString } from '@/lib/season';
import { isLateWeek, podVerdict, type PodMathRow } from '@/lib/podMath';

export const dynamic = 'force-dynamic';

export interface MyPodTeam { cardId: string; teamNumber: string; leagueName: string; level: string; rank: number; score: number; advancing: boolean; left: number | null; /** late in the week: one line on what has to happen (lib/podMath) */ verdict?: { status: 'clinched' | 'out' | 'open'; line: string } }
export interface MyPod { round: number; pod: number; gameweek: string; started: boolean; advance: number; second: number; third: number; teams: MyPodTeam[] }

export async function GET(req: Request) {
  const limited = rateLimit(req, RATE_LIMITS.general);
  if (limited) return limited;
  const headers = { 'cache-control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' };
  const wallet = (getSearchParam(req, 'wallet') || '').toLowerCase();
  if (!isFirestoreConfigured() || !/^0x[0-9a-f]{40}$/.test(wallet)) return json({ pods: [] }, { status: 200, headers });
  const db = getAdminFirestore();
  const mine = await db.collection('playoff_entries').where('owner', '==', wallet).get();
  const podKeys = new Map<string, { round: number; pod: number }>();
  const mineIds = new Set<string>();
  for (const d of mine.docs) {
    const x = d.data() as Record<string, unknown>;
    if (x.alive === false) continue;
    const round = x.stage === 'round2' ? 2 : x.stage === 'round1' ? 1 : 0;
    const pod = Number(round === 2 ? x.r2Pod : x.r1Pod) || 0;
    if (!round || !pod) continue;
    mineIds.add(d.id);
    podKeys.set(`2026-r${round}-${pod}`, { round, pod });
  }
  if (!podKeys.size) return json({ pods: [] }, { status: 200, headers });
  // Snapshot path: the request names a version → build from the published pod snapshots (one read per pod instead of
  // ~20), identical to what the pod popup and My Teams show. Any pod missing → the direct calculation below.
  const v = getSearchParam(req, 'v') || '';
  if (v) {
    try {
      const want = Array.from(podKeys.values()); const out: MyPod[] = []; const seen = new Set<string>(); let ok = true;
      for (const round of [1, 2]) {
        const nums = want.filter((k) => k.round === round).map((k) => k.pod);
        if (!nums.length) continue;
        const snaps = await readPodSnaps(db, gameweekString(14 + round), round, nums);
        for (const n of nums) {
          const s = snaps.get(n); if (!s || !s.rows.length) { ok = false; break; }
          seen.add(s.v);
          // One-line "what has to happen" per team, once the pod is down to its last few players. Never allowed to break the list.
          const verdicts = new Map<string, MyPodTeam['verdict']>();
          try { const mr = s.rows as unknown as PodMathRow[]; if (isLateWeek(mr, s.started)) for (const r of mr) if (mineIds.has(r.cardId)) verdicts.set(r.cardId, podVerdict(r, mr, s.advance)); } catch { /* list still shows without it */ }
          out.push({ round, pod: n, gameweek: s.gameweek, started: s.started, advance: s.advance, second: s.rows[s.advance - 1]?.score ?? 0, third: s.rows[s.advance]?.score ?? 0,
            teams: s.rows.filter((r) => mineIds.has(r.cardId)).map((r) => ({ cardId: r.cardId, teamNumber: r.teamNumber, leagueName: r.leagueName, level: r.level, rank: r.rank, score: r.score, advancing: r.advancing, left: r.left, ...(verdicts.get(r.cardId) ? { verdict: verdicts.get(r.cardId) } : {}) })) });
        }
        if (!ok) break;
      }
      if (ok && out.length && seen.size === 1) {
        const got = Array.from(seen)[0];
        out.sort((a, b) => a.round - b.round || a.pod - b.pod);
        return json({ pods: out, v: got }, { status: 200, headers: { 'cache-control': versionedCache(got === v) } });
      }
    } catch { /* fall back */ }
  }
  const keys = Array.from(podKeys.keys());
  const podDocs = await db.getAll(...keys.map((k) => db.collection('playoff_pods').doc(k)));
  const podCards = new Map<string, { ids: string[]; gw: string; advance: number }>();
  for (const p of podDocs) {
    const x = (p.data() ?? {}) as { cards?: string[]; gameweek?: string; advance?: number };
    if (p.exists) podCards.set(p.id, { ids: (x.cards ?? []).map(String), gw: String(x.gameweek ?? ''), advance: Number(x.advance ?? 2) });
  }
  const refsE: FirebaseFirestore.DocumentReference[] = []; const refsS: FirebaseFirestore.DocumentReference[] = [];
  podCards.forEach(({ ids, gw }) => { for (const id of ids) { refsE.push(db.collection('playoff_entries').doc(id)); refsS.push(db.collection(`draftTokenLeaderboard/${gw}/cards`).doc(id)); } });
  // getAll in chunks of 300 refs — a 60-pod owner is 600 + 600 docs.
  const chunked = async (refs: FirebaseFirestore.DocumentReference[]) => { const out: FirebaseFirestore.DocumentSnapshot[] = []; for (let i = 0; i < refs.length; i += 300) out.push(...(await db.getAll(...refs.slice(i, i + 300)))); return out; };
  const [entries, scored] = await Promise.all([chunked(refsE), chunked(refsS)]);
  const entryOf = new Map(entries.map((e) => [e.id, (e.data() ?? {}) as Record<string, unknown>]));
  const leftByGw = new Map<string, Set<string> | null>();
  for (const gw of new Set(Array.from(podCards.values()).map((p) => p.gw))) leftByGw.set(gw, await teamsLeftFor(db, gw));
  const gwOfCard = new Map<string, string>(); podCards.forEach(({ ids, gw }) => { for (const id of ids) gwOfCard.set(id, gw); });
  const scoreOf = new Map<string, { score: number; slots: number[]; real: string; left: number | null }>();
  for (const s of scored) {
    const x = (s.data() ?? {}) as { ScoreWeek?: number; Card?: { RealTokenId?: unknown }; Roster?: Record<string, Array<{ ScoreWeek?: number; Team?: string; PlayerId?: string }>> };
    const slots: number[] = []; const tl = leftByGw.get(gwOfCard.get(s.id) ?? '') ?? null; let left = 0;
    for (const pos of ['QB', 'RB', 'WR', 'TE', 'DST']) for (const pl of x.Roster?.[pos] ?? []) { slots.push(Number(pl?.ScoreWeek ?? 0)); if (tl && tl.has(rosterTeam(pl))) left++; }
    slots.sort((a, b) => b - a);
    scoreOf.set(s.id, { score: Math.round(Number(x.ScoreWeek ?? 0) * 100) / 100, slots, real: String(x.Card?.RealTokenId ?? ''), left: tl ? left : null });
  }
  const pods: MyPod[] = [];
  podCards.forEach(({ ids, gw, advance }, key) => {
    const { round, pod } = podKeys.get(key)!;
    const seedKey = round === 2 ? 'r2Seed' : 'r1Seed';
    const rows = ids.map((id) => { const e = entryOf.get(id) ?? {}; const sc = scoreOf.get(id) ?? { score: 0, slots: [], real: '', left: null }; return { id, e, seed: Number(e[seedKey] ?? 0), ...sc }; });
    rows.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      for (let i = 0; i < Math.max(a.slots.length, b.slots.length); i++) { const d = (b.slots[i] ?? 0) - (a.slots[i] ?? 0); if (d) return d; }
      return a.seed - b.seed;
    });
    const started = rows.some((r) => r.score > 0);
    const teams: MyPodTeam[] = [];
    rows.forEach((r, i) => {
      if (!mineIds.has(r.id)) return;
      const tok = /^\d+$/.test(r.real) ? r.real : (r.e.token ? String(r.e.token) : r.id);
      teams.push({ cardId: r.id, teamNumber: tok, leagueName: String(r.e.leagueName ?? ''), level: String(r.e.level ?? 'Pro'), rank: i + 1, score: r.score, advancing: started && i < advance, left: r.left });
    });
    pods.push({ round, pod, gameweek: gw, started, advance, second: rows[advance - 1]?.score ?? 0, third: rows[advance]?.score ?? 0, teams });
  });
  pods.sort((a, b) => a.round - b.round || a.pod - b.pod);
  return json({ pods }, { status: 200, headers });
}
