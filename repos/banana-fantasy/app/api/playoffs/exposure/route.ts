/**
 * GET /api/playoffs/exposure?wallet=0x… — exposure across ONLY this owner's teams still alive in the playoffs
 * (Boris 2026-12-15). Same shape as /api/exposure so the Exposure page can swap data sets. One indexed query +
 * one marketplace_index read per alive team (rosters are already stored there); CDN-cached 5 min per wallet.
 */
import { rateLimit, RATE_LIMITS } from '@/lib/rateLimit';
import { getSearchParam, json } from '@/lib/api/routeUtils';
import { getAdminFirestore, isFirestoreConfigured } from '@/lib/firebaseAdmin';
import { playoffGameweek, readField, readPodRosters } from '@/lib/playoffStandings';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const limited = rateLimit(req, RATE_LIMITS.general);
  if (limited) return limited;
  const headers = { 'cache-control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' };
  const wallet = (getSearchParam(req, 'wallet') || '').toLowerCase();
  const empty = { live: false, username: '', totalDrafts: 0, exposures: [] };
  if (!isFirestoreConfigured() || !/^0x[0-9a-f]{40}$/.test(wallet)) return json(empty, { status: 200, headers });
  const db = getAdminFirestore();
  const [meta, snap] = await Promise.all([db.doc('playoff_meta/2026').get(), db.collection('playoff_entries').where('owner', '==', wallet).get()]);
  if (!meta.exists) return json(empty, { status: 200, headers });
  const aliveDocs = snap.docs.filter((d) => (d.data() as { alive?: boolean }).alive !== false);
  const tokens = aliveDocs.map((d) => String((d.data() as { token?: string | null }).token ?? '')).filter((t) => /^\d+$/.test(t));
  // Wheel/promo seats that were never linked to an on-chain token have no marketplace_index row — read their
  // roster from the scored card instead so they're counted with the rest (UtahUtes22's HOF wheel seat, 12/15).
  const unlinked = aliveDocs.filter((d) => !/^\d+$/.test(String((d.data() as { token?: string | null }).token ?? ''))).map((d) => d.id);
  const counts = new Map<string, { n: number; adp: number; adpN: number; pick: number; pickN: number }>();
  let teams = 0;
  for (let i = 0; i < tokens.length; i += 300) {
    const docs = await db.getAll(...tokens.slice(i, i + 300).map((t) => db.collection('marketplace_index').doc(t)), { fieldMask: ['players'] });
    for (const d of docs) {
      const players = ((d.data() as { players?: Array<{ team?: string; pos?: string; adp?: number; pick?: number }> } | undefined)?.players) ?? [];
      if (!players.length) continue;
      teams++;
      for (const p of players) {
        const key = `${String(p.team ?? '').toUpperCase()} ${String(p.pos ?? '').toUpperCase()}`.trim();
        if (!key.includes(' ')) continue;
        const c = counts.get(key) ?? { n: 0, adp: 0, adpN: 0, pick: 0, pickN: 0 };
        c.n++;
        if (Number(p.adp) > 0) { c.adp += Number(p.adp); c.adpN++; }
        if (Number(p.pick) > 0) { c.pick += Number(p.pick); c.pickN++; }
        counts.set(key, c);
      }
    }
  }
  if (unlinked.length) {
    const docs = await db.getAll(...unlinked.map((id) => db.collection('draftTokenLeaderboard/2026REG-15/cards').doc(id)), { fieldMask: ['Roster'] });
    for (const d of docs) {
      const R = ((d.data() as { Roster?: Record<string, Array<{ PlayerId?: string }>> } | undefined)?.Roster) ?? {};
      const ids = ['QB', 'RB', 'WR', 'TE', 'DST'].flatMap((pos) => (R[pos] ?? []).map((pl) => String(pl?.PlayerId ?? '')));
      if (!ids.length) continue;
      teams++;
      for (const id of ids) {
        const key = id.toUpperCase().replace('-', ' ').trim();
        if (!key.includes(' ')) continue;
        const c = counts.get(key) ?? { n: 0, adp: 0, adpN: 0, pick: 0, pickN: 0 };
        c.n++;
        counts.set(key, c);
      }
    }
  }
  const exposures = Array.from(counts, ([teamPosition, c]) => {
    const [team, position] = teamPosition.split(' ');
    return { team, position, teamPosition, drafts: c.n, totalDrafts: teams, exposure: teams ? Math.round((c.n / teams) * 100) : 0, displayName: `${team}-${position}`, ...(c.adpN ? { adp: Math.round(c.adp / c.adpN) } : {}), ...(c.pickN ? { avgPick: Math.round((c.pick / c.pickN) * 10) / 10 } : {}) };
  }).sort((a, b) => b.drafts - a.drafts);
  const gw = await playoffGameweek(db);
  // Field ownership: share of ALL alive playoff teams holding each player (Discord ask 2026-12-19) — one saved summary.
  let fieldTeams = 0;
  // Every player's count across the whole alive field, most owned first (Vertig0 2026-12-19) — same saved summary, no extra reads.
  let fieldAll: Array<[string, number]> = [];
  try {
    const f = await readField(db, gw);
    if (f) { fieldTeams = f.teams; fieldAll = Object.entries(f.counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])); for (const e of exposures as Array<{ teamPosition: string; fieldCount?: number; field?: number; most?: true }>) { const n = f.counts[e.teamPosition] ?? 0; e.fieldCount = n; e.field = Math.round((n / f.teams) * 100); if (f.leaders?.[e.teamPosition] === wallet) e.most = true; } }
  } catch { /* field share is optional */ }
  // Pod rivals: this owner's pod teams vs the OTHER teams in those same pods — that's who they're actually competing
  // with this round (Boris 2026-12-20). One saved doc; null in the finals, where the page falls back to the whole field.
  let podRivals: { pods: number; mineTeams: number; oppTeams: number; players: Array<[string, number, number]> } | null = null;
  try {
    const R = await readPodRosters(db, gw);
    if (R) {
      const mineIds = new Set(aliveDocs.map((d) => d.id).filter((id) => !!R[id]));
      const myPods = new Set<number>(); mineIds.forEach((id) => myPods.add(R[id][0]));
      if (myPods.size) {
        const tally = new Map<string, [number, number]>(); let mineTeams = 0; let oppTeams = 0;
        for (const [id, r] of Object.entries(R)) {
          if (!myPods.has(r[0])) continue;
          const isMine = mineIds.has(id); if (isMine) mineTeams++; else oppTeams++;
          for (let i = 1; i < r.length; i++) { const k = String(r[i]); const t = tally.get(k) ?? [0, 0]; t[isMine ? 0 : 1]++; tally.set(k, t); }
        }
        if (mineTeams && oppTeams) podRivals = { pods: myPods.size, mineTeams, oppTeams, players: Array.from(tally, ([k, t]) => [k, t[0], t[1]] as [string, number, number]) };
      }
    }
  } catch { /* optional */ }
  // This week's games (name, state, kickoff) so the page can group exposure by game — "what do I root for tonight".
  let games: Array<{ name: string; state: string; date: string }> = [];
  try {
    const st = (await db.doc(`stats/${gw}`).get()).data() as { games?: Array<{ name?: string; state?: string; date?: string }> } | undefined;
    games = (st?.games ?? []).map((g) => ({ name: String(g.name ?? ''), state: String(g.state ?? ''), date: String(g.date ?? '') })).filter((g) => g.name);
  } catch { /* by-game view is optional */ }
  return json({ live: true, username: '', totalDrafts: teams, exposures, games, fieldTeams, fieldAll, podRivals }, { status: 200, headers });
}
