/**
 * GET /api/playoffs/mine?wallet=0x… — this owner's teams that made the 2026 playoffs (built 2026-12-15 from the
 * frozen Week 14 standings; collections playoff_entries / playoff_pods / playoff_meta). One indexed query,
 * CDN-cached 5 min per wallet. Teams NOT returned here did not advance.
 */
import { rateLimit, RATE_LIMITS } from '@/lib/rateLimit';
import { getSearchParam, json } from '@/lib/api/routeUtils';
import { getAdminFirestore, isFirestoreConfigured } from '@/lib/firebaseAdmin';
import { isWalletAdmin } from '@/lib/adminAllowlist';
import { playoffGameweek, readStandings, readPublishedStandings, versionedCache } from '@/lib/playoffStandings';
import { finalsPrize, isFinalsWeek } from '@/lib/finals';
import { claimPlayoffEntriesForHolder } from '@/lib/playoffOwners';

export const dynamic = 'force-dynamic';

export interface PlayoffEntry {
  cardId: string;
  token: string | null;
  leagueId: string | null;
  leagueName: string;
  stage: 'round1' | 'round2' | 'finals' | 'out';
  alive: boolean;
  finalsDirect: boolean;
  hofTrack: boolean;
  via: string;
  pod: number | null;
  round: number;
  /** Live place in this round's pod (1–10); null before the round or outside a pod. */
  podRank?: number | null;
  podScore?: number | null;
  podAdvancing?: boolean;
  /** False until any team in the pod has scored this round. */
  podStarted?: boolean;
  /** Roster players whose NFL game this week isn't final yet; null when unknown. */
  podLeft?: number | null;
  /** The Finals (Week 17): live place among the 155, its score, what that place pays, players still to play. Absent until teams are in. */
  finals?: { rank: number; score: number; win: number; left: number | null; started: boolean; of: number };
  /** A team that lost in a pod: the round, its pod and the place it finished there. */
  lost?: { round: number; pod: number; rank: number | null };
}

export async function GET(req: Request) {
  const limited = rateLimit(req, RATE_LIMITS.general);
  if (limited) return limited;
  const headers = { 'cache-control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' };
  const wallet = (getSearchParam(req, 'wallet') || '').toLowerCase();
  if (!isFirestoreConfigured() || !/^0x[0-9a-f]{40}$/.test(wallet)) return json({ live: false, entries: [] }, { status: 200, headers });
  const db = getAdminFirestore();
  // eslint-disable-next-line prefer-const
  let [meta, snap] = await Promise.all([db.doc('playoff_meta/2026').get(), db.collection('playoff_entries').where('owner', '==', wallet).get()]);
  // Tokens this wallet's own page says it holds (My Teams' live on-chain list): if one is a playoff team still listed
  // under its previous owner (bought on OpenSea / transferred), confirm on-chain and move it now instead of at the nightly sweep.
  const held = (getSearchParam(req, 'tokens') || '').split(',').map((t) => t.trim()).filter((t) => /^\d{1,11}$/.test(t)).slice(0, 500);
  if (meta.exists && held.length) {
    try {
      const mine = new Set(snap.docs.map((d) => String((d.data() as { token?: unknown }).token ?? '')));
      const moved = await claimPlayoffEntriesForHolder(db, wallet, held, mine);
      if (moved.length) snap = await db.collection('playoff_entries').where('owner', '==', wallet).get();
    } catch { /* the nightly sweep is the backstop */ }
  }
  const entries: PlayoffEntry[] = snap.docs.map((d) => {
    const x = d.data() as Record<string, unknown>;
    const stage = String(x.stage ?? 'round1') as PlayoffEntry['stage'];
    const round = stage === 'finals' ? 3 : stage === 'round2' ? 2 : 1;
    const pod = stage === 'round2' ? Number(x.r2Pod ?? 0) || null : stage === 'round1' ? Number(x.r1Pod ?? 0) || null : null;
    return {
      cardId: d.id, token: x.token ? String(x.token) : null, leagueId: x.leagueId ? String(x.leagueId) : null, leagueName: String(x.leagueName ?? ''),
      ...(stage === 'out' && (x.outRound === 1 || x.outRound === 2) && Number(x[`r${x.outRound}Pod`]) > 0 ? { lost: { round: x.outRound, pod: Number(x[`r${x.outRound}Pod`]), rank: Number(x[`r${x.outRound}Rank`]) || null } } : {}),
      stage, alive: x.alive !== false, finalsDirect: !!x.finalsDirect, hofTrack: !!x.hofTrack, via: String(x.via ?? ''), pod, round,
    };
  });
  // Live pod places from the shared standings summary (one doc read; see lib/playoffStandings).
  // best = this owner's top-scoring team this round and where it ranks among ALL alive teams (the leaderboard only lists the top 200).
  let best: { rank: number; of: number; score: number; leagueName: string } | null = null;
  const wantV = getSearchParam(req, 'v') || ''; let gotV = ''; const gw = await playoffGameweek(db);
  if (meta.exists && entries.length) {
    try {
      // Snapshot path: the request names a version → use the published summary as-is (it changes together with the pod
      // snapshots). No published summary → the previous self-refreshing read.
      const pub = wantV || isFinalsWeek(gw) ? await readPublishedStandings(db, gw) : null;
      if (pub) gotV = pub.v;
      const st = pub ? pub.teams : await readStandings(db, gw);
      for (const e of entries) { const t = st[e.cardId]; if (t && e.alive && e.pod === t[1] && e.round === t[0]) { e.podRank = t[2]; e.podScore = t[3]; e.podAdvancing = t[4] === 1; e.podStarted = t[5] === 1; e.podLeft = typeof t[6] === 'number' && t[6] >= 0 ? t[6] : null; } }
      if (isFinalsWeek(gw)) { const of = Object.keys(st).length; for (const e of entries) { const t = st[e.cardId]; if (t && t[0] === 3 && e.stage === 'finals') e.finals = { rank: t[2], score: t[3], win: finalsPrize(t[2]), left: typeof t[6] === 'number' && t[6] >= 0 ? t[6] : null, started: t[5] === 1, of }; } }
      const top = entries.filter((e) => e.podStarted && typeof e.podScore === 'number').sort((a, b) => (b.podScore ?? 0) - (a.podScore ?? 0))[0];
      if (top && (top.podScore ?? 0) > 0) {
        const all = Object.values(st);
        best = { rank: 1 + all.filter((t) => t[3] > (top.podScore ?? 0)).length, of: all.length, score: top.podScore ?? 0, leagueName: top.leagueName };
      }
    } catch { /* places are optional */ }
  }
  // KFFL private board: only tells the page whether to show the button; the board itself is auth-gated.
  const kfflMembers = ((meta.data() as { kffl?: { members?: string[] } } | undefined)?.kffl?.members ?? []).map((m) => m.toLowerCase());
  return json({ live: meta.exists, entries, best, kffl: kfflMembers.includes(wallet) || isWalletAdmin(wallet), ...(gotV ? { v: gotV } : {}) }, { status: 200, headers: wantV && gotV ? { 'cache-control': versionedCache(gotV === wantV) } : headers });
}
