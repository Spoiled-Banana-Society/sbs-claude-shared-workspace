import { rateLimit, RATE_LIMITS } from "@/lib/rateLimit";
import { scoreCacheControl } from '@/lib/playersLeft';
import { isPastRound, loadAlive, loadAliveAt, loadPastRound, roundOf, versionedCache, type PastRound } from '@/lib/playoffStandings';
export const dynamic = "force-dynamic";
import { json, jsonError, getSearchParam } from '@/lib/api/routeUtils';
import { resolveHolders } from '@/lib/marketplace/holders';
import { getAdminFirestore, isFirestoreConfigured } from '@/lib/firebaseAdmin';
import { currentGameweek } from '@/lib/season';
import type { LeaderboardEntry } from '@/types';
import { bananaPlaceholderName } from '@/utils/helpers';

/**
 * Global leaderboard — reads the scorer's output directly from Firestore
 * (`draftTokenLeaderboard/{gameweek}/cards`, one CardScores doc per drafted
 * team, written by scripts/espn-scorer.mjs). The Go route this used to proxy
 * (`/league/leaderboard/global/...`) never existed (404 all season).
 *
 * Query: gameweek (default: current), orderBy (season|week, default season),
 * level (all|Pro|HOF|Jackpot|JackHOF), limit (<= 500), wallet (marks isCurrentUser).
 * Returns LeaderboardEntry[] plus ownerWallet/leagueId/cardId/level per row.
 */
const LEVEL_MAP: Record<string, string> = {
  pro: 'Pro',
  hof: 'Hall of Fame',
  'hall of fame': 'Hall of Fame',
  jackpot: 'Jackpot',
  jackhof: 'JackHOF',
};

type Row = LeaderboardEntry & {
  ownerWallet: string;
  leagueId: string;
  leagueName: string;
  cardId: string;
  level: string;
};

export async function GET(req: Request) {
  const rateLimited = rateLimit(req, RATE_LIMITS.general);
  if (rateLimited) return rateLimited;
  try {
    if (!isFirestoreConfigured()) return jsonError('Leaderboard not configured', 503);
    const gameweek = getSearchParam(req, 'gameweek') || currentGameweek();
    if (!/^\d{4}REG-\d{2}$/.test(gameweek)) return jsonError('Invalid gameweek', 400);
    const orderRaw = (getSearchParam(req, 'orderBy') || 'season').toLowerCase();
    const orderField = orderRaw.includes('week') ? 'ScoreWeek' : 'ScoreSeason';
    const levelRaw = (getSearchParam(req, 'level') || 'all').toLowerCase();
    const level = levelRaw === 'all' ? null : LEVEL_MAP[levelRaw] ?? null;
    if (levelRaw !== 'all' && !level) return jsonError('Invalid level', 400);
    const limit = Math.min(500, Math.max(1, parseInt(getSearchParam(req, 'limit') || '200', 10) || 200));
    const me = (getSearchParam(req, 'wallet') || '').toLowerCase();
    // Playoffs section of the leaderboard (2026-12-15): only teams still alive. Firestore can't join, so read a
    // deeper slice by score and keep the alive ones (≈1 in 5 teams made it). Still CDN-cached 5 min.
    const aliveOnly = getSearchParam(req, 'alive') === '1';
    const fetchN = limit;

    const db = getAdminFirestore();
    const col = db.collection(`draftTokenLeaderboard/${gameweek}/cards`);
    let docs: FirebaseFirestore.DocumentSnapshot[];
    const snapV = aliveOnly ? (getSearchParam(req, 'v') || '') : ''; let snapMatch = false;
    let past: PastRound | null = null; // a finished playoff round: everyone who played it, with that round's pods
    if (aliveOnly) {
      // Playoffs section: load exactly the alive teams' cards (by id), rank in memory. Always the full alive field —
      // the old "deeper slice by score" approach returned too few teams once only ~4% of cards were alive (Week 16+).
      // Memoized per instance so level filters / different viewers / pages reuse one load.
      // With a snapshot version in the request, load the cards for exactly that version (see "ONE published snapshot").
      let all: FirebaseFirestore.DocumentSnapshot[];
      if (await isPastRound(db, gameweek)) { past = await loadPastRound(db, gameweek); all = past.docs; }
      else {
        const ld = snapV ? await loadAliveAt(db, gameweek, snapV) : await loadAlive(db, gameweek);
        snapMatch = !!snapV && ld.token === snapV;
        all = ld.docs;
      }
      const pool = level ? all.filter((d) => d.get('Level') === level) : all;
      const noWeek = orderField === 'ScoreWeek' && !pool.some((d) => Number(d.get('ScoreWeek') ?? 0) > 0);
      const f = noWeek ? 'ScoreSeason' : orderField;
      docs = [...pool].sort((x, y) => Number(y.get(f) ?? 0) - Number(x.get(f) ?? 0) || x.id.localeCompare(y.id, undefined, { numeric: true })).slice(0, limit);
    } else {
    try {
      let q = col.orderBy(orderField, 'desc');
      if (level) q = q.where('Level', '==', level);
      docs = (await q.limit(fetchN).get()).docs;
    } catch (err) {
      // Level + score composite index still building (created 9/9): order
      // only, filter the level in memory from a deeper slice.
      if (!level || !/index/i.test(String((err as Error)?.message))) throw err;
      const wide = await col.orderBy(orderField, 'desc').limit(3000).get();
      docs = wide.docs.filter((d) => d.get('Level') === level).slice(0, fetchN);
    }

    // No weekly scores yet (before the week's first game everyone is 0 → arbitrary order): serve season order
    // instead so the board reads highest season total first until the week starts (Boris 2026-09-15).
    if (orderField === 'ScoreWeek' && (docs.length === 0 || Number(docs[0].get('ScoreWeek') ?? 0) <= 0)) {
      let q2 = col.orderBy('ScoreSeason', 'desc');
      if (level) q2 = q2.where('Level', '==', level);
      docs = (await q2.limit(fetchN).get()).docs;
    }
    }
    // Players still to play this week (Boris 2026-09-21: "2/15 players left"). The scorer writes the week's
    // games + states to stats/{gw}; NFL teams with a game not yet final = "left". One extra doc read per request
    // (this response is CDN-cached 5 min), zero extra reads per row.
    // Rosters say WAS, the scorer's game list says WSH (2026-09-22: 105 Washington picks were never counted as "left").
    const TEAM_ALIAS: Record<string, string> = { WAS: 'WSH', JAC: 'JAX', LA: 'LAR', STL: 'LAR', SD: 'LAC', OAK: 'LV' };
    const normTeam = (t: string) => { const u = t.trim().toUpperCase(); return TEAM_ALIAS[u] ?? u; };
    const teamsLeft = new Set<string>();
    let anyLive = false; // a game in progress → keep the 5-minute cache; none → 15 minutes (scores can't move)
    try {
      const st = (await db.collection('stats').doc(gameweek).get()).data() as { games?: Array<{ name?: string; state?: string }> } | undefined;
      for (const g of st?.games ?? []) if (g.state === 'in') anyLive = true;
      for (const g of st?.games ?? []) if (g.state !== 'post') for (const t of String(g.name ?? '').split(/\s*(?:@|vs\.?)\s*/i)) if (t.trim()) teamsLeft.add(normTeam(t));
    } catch { /* no game list → no pills */ }
    const playersLeftOf = (d: Record<string, unknown>) => {
      const out: string[] = [];
      let size = 0;
      const R = (d.Roster ?? {}) as Record<string, Array<{ Team?: string; Position?: string; PlayerId?: string }>>;
      // Picks are team-position slots (PlayerId "LAR-WR1", "BUF-QB", "NE-DST"); show exactly that slot: "LAR WR1" (Boris 2026-09-21).
      for (const pos of ['QB', 'RB', 'WR', 'TE', 'DST']) for (const p of R[pos] ?? []) {
        size++;
        const team = normTeam(String(p?.Team ?? ''));
        if (!teamsLeft.has(team)) continue;
        const pid = String(p?.PlayerId ?? '');
        out.push(pid.includes('-') ? pid.replace('-', ' ') : `${team} ${String(p?.Position ?? pos)}`);
      }
      return { left: out, size };
    };
    // competition ranking: equal scores share a rank (pre-kickoff everyone is #1)
    let rank = 0;
    let prevKey = '';
    const rows: Row[] = docs.map((doc, i) => {
      const d = doc.data() as Record<string, unknown>;
      const key = `${Number(d.ScoreWeek ?? 0)}|${Number(d.ScoreSeason ?? 0)}`;
      if (i === 0 || key !== prevKey) rank = i + 1;
      prevKey = key;
      const card = (d.Card ?? {}) as Record<string, unknown>;
      const pfp = (d.PFP ?? {}) as Record<string, unknown>;
      const owner = String(d.OwnerId ?? card.OwnerId ?? '').toLowerCase();
      const cardId = String(d.CardId ?? doc.id);
      return {
        rank,
        // Never a raw wallet (brand rule): unset names come through as the wallet from the legacy PFP block.
        username: (() => { const n = String(pfp.DisplayName || '').trim(); return n && n.toLowerCase() !== owner && !/^0x[0-9a-f]{40}$/i.test(n) ? n : bananaPlaceholderName(owner); })(),
        // "Team #4566 · League #392" (Boris 2026-09-21): label both numbers; the type (Pro/HOF/…) is a colored tag from `level`.
        teamName: (() => { const ln = String(card.LeagueDisplayName || card.LeagueId || ''); const m = ln.match(/#\s*(\d+)/); return `Team #${String(card.RealTokenId || cardId)} · League ${m ? `#${m[1]}` : ln}`; })(),
        seasonScore: Number(d.ScoreSeason ?? 0),
        weeklyScore: Number(d.ScoreWeek ?? 0),
        isCurrentUser: !!me && owner === me,
        ownerWallet: owner,
        leagueId: String(card.LeagueId ?? ''),
        leagueName: String(card.LeagueDisplayName ?? ''),
        cardId,
        level: String(d.Level ?? card.Level ?? ''),
        ...(() => { if (!teamsLeft.size) return { playersLeft: [] as string[], rosterSize: 0 }; const r = playersLeftOf(d); return { playersLeft: r.left, rosterSize: r.size }; })(),
      };
    });
    // Playoffs (2026-12-15): tag each row with its playoff pod / Finals so the board can open the pod.
    try {
      if (past) {
        const pods = past.pods; const round = roundOf(gameweek);
        for (const row of rows) {
          const r = row as Row & { playoffStage?: string; playoffPod?: number; playoffRound?: number }; const pod = pods.get(r.cardId);
          if (pod === undefined) continue;
          if (pod === null) { r.playoffStage = 'finals'; continue; }
          r.playoffStage = `round${round}`; r.playoffPod = pod; r.playoffRound = round;
        }
      } else if (rows.length && (await db.doc('playoff_meta/2026').get()).exists) {
        const ents = await db.getAll(...rows.map((r) => db.collection('playoff_entries').doc(r.cardId)), { fieldMask: ['stage', 'alive', 'r1Pod', 'r2Pod'] });
        ents.forEach((e, i) => {
          const x = e.data() as { stage?: string; alive?: boolean; r1Pod?: number; r2Pod?: number } | undefined;
          if (!x || x.alive === false) return;
          const r = rows[i] as Row & { playoffStage?: string; playoffPod?: number; playoffRound?: number };
          r.playoffStage = String(x.stage ?? '');
          if (x.stage === 'round1' && x.r1Pod) { r.playoffPod = Number(x.r1Pod); r.playoffRound = 1; }
          if (x.stage === 'round2' && x.r2Pod) { r.playoffPod = Number(x.r2Pod); r.playoffRound = 2; }
        });
      }
    } catch { /* tags are optional */ }
    // Bought teams show the current holder, not the drafter (GatorMAB, Team #13147).
    // A card's own id is its chain token only when it's a normal (short) number. The 66 seats with a long internal id
    // carry their real token in the team name ("Team #3761") — use that, or a sold seat keeps showing its old owner.
    const tokOf = (r: Row) => (/^\d{1,11}$/.test(r.cardId) ? r.cardId : String(r.teamName.match(/^Team #(\d{1,11})\b/)?.[1] ?? ''));
    const holders = await resolveHolders(db, rows.map(tokOf).filter(Boolean));
    for (const r of rows) {
      const holder = holders.get(tokOf(r));
      if (!holder || holder === r.ownerWallet) continue;
      r.ownerWallet = holder;
      r.username = bananaPlaceholderName(holder); // client resolves the real display name + pfp by wallet
      r.isCurrentUser = !!me && holder === me;
    }
    // Season 2026-09-10: CDN-cached 5 min per URL (wallet is in the query string, so per-user rows stay per-user).
    return json(rows, { status: 200, headers: { 'cache-control': snapV ? versionedCache(snapMatch) : scoreCacheControl(anyLive) } });
  } catch (err) {
    console.error('Leaderboard fetch failed:', err);
    return jsonError('Failed to fetch leaderboard', 500);
  }
}
