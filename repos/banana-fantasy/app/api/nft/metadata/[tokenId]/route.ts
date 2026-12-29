import { getAdminFirestore, isFirestoreConfigured } from '@/lib/firebaseAdmin';
import { prizeLabel } from '@/lib/cardWinnings';
import { resolveCard } from '@/lib/nftCardServer';
import { buildTieredDraftPassUrl } from '@/lib/nftCard';
import { passTypeLabel } from '@/lib/nftPassClassify';
import { resolveLeagueNumber } from '@/lib/opensea';
import { upsertMarketplaceIndex, normalizeLevel } from '@/lib/marketplaceIndex';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

/**
 * GET /api/nft/metadata/[tokenId]
 *
 * The BBB4 tokenURI resolves here (baseURI = ".../api/nft/metadata/").
 * ERC-721 / OpenSea JSON keyed on the on-chain token id. The image is always
 * the obsidian card (resolveCard): drafted → tier team, un-drafted → grey pass.
 * Drafted-or-not is authoritative (exact realTokenId roster), so a minted-but-
 * undrafted pass never false-renders as a team.
 */
export async function GET(_req: Request, { params }: { params: { tokenId: string } }) {
  const tokenId = String(params.tokenId || '').trim().replace(/\.json$/i, '');
  const headers = { 'content-type': 'application/json', 'cache-control': 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400' };
  if (!/^\d+$/.test(tokenId)) {
    return new Response(JSON.stringify({ error: 'invalid token id' }), { status: 400, headers });
  }

  let card;
  try {
    card = await resolveCard(tokenId);
  } catch (err) {
    logger.warn('nft.metadata_resolve_failed', { tokenId, error: String(err) });
    card = { image: '', drafted: false, level: 'Pro', players: [] };
  }

  if (!card.drafted) {
    // Authoritative: resolveCard already consulted the Go API's CURRENT
    // pass/team split (classifyToken). If it says this token is an undrafted
    // pass, render the grey pass — do NOT second-guess it from the index.
    //
    // We deliberately do NOT "stick" a prior index 'team' record here. On
    // staging, on-chain ids get reused across contract eras (a number that was
    // a drafted team last era is re-minted as a fresh pass this era), so
    // "once a team, always a team" is FALSE and would freeze those ghosts as
    // teams forever, blocking the index's self-healing. The pass-upsert below
    // heals any stale 'team' record back to 'pass'.
    const passType = passTypeLabel(card.passType);

    // A wheel-won JP/HOF pass that's still FILLING has no tier stamp yet (the
    // chain trait only lands at draft fill). Surface its wheel tier as a Level
    // trait NOW so OpenSea's "Level: Jackpot/Hall of Fame" filter shows it while
    // it's sellable. Undrafted Pro passes get no Level (same as before).
    let wheelLevel: 'jackpot' | 'hof' | 'jackhof' | null = null;
    try {
      const { getFillingWheelPassLevels } = await import('@/lib/db');
      wheelLevel = (await getFillingWheelPassLevels([tokenId]))[tokenId] ?? null;
    } catch { /* best-effort */ }
    const levelLabel = wheelLevel === 'jackpot' ? 'Jackpot' : wheelLevel === 'hof' ? 'Hall of Fame' : wheelLevel === 'jackhof' ? 'JackHOF' : null;

    // A filling JP/HOF pass should LOOK like its tier (gold HOF / red Jackpot),
    // not the grey default — same tiered art our own marketplace renders. Only
    // wheel JP/HOF passes get this; a plain Pro pass keeps the grey card.
    const passImage = wheelLevel
      ? buildTieredDraftPassUrl(tokenId, wheelLevel)
      : (card.image || `https://banana-fantasy-sbs.vercel.app/api/og/team-card?d=`);

    // Self-healing stamp. Awaited (best-effort, never throws) because Vercel
    // freezes the function after the response — a fire-and-forget write wouldn't
    // land. This route is OFF the live-draft/generating hot path, so the ~30ms
    // is invisible there. Passes have no league.
    await upsertMarketplaceIndex(tokenId, { level: normalizeLevel(levelLabel || card.level), status: 'pass', image: passImage });
    return new Response(JSON.stringify({
      name: `Draft Pass #${tokenId}`,
      description: 'A Banana Best Ball IV draft pass. Reveals into your Digital Team after you draft.',
      image: passImage,
      attributes: [
        { trait_type: 'Status', value: 'Draft Pass' },
        { trait_type: 'Pass Type', value: passType },
        { trait_type: 'Draft Pass #', value: tokenId },
        ...(levelLabel ? [{ trait_type: 'Level', value: levelLabel }] : []),
      ],
    }), { status: 200, headers });
  }

  // Drafted team. NAME is ALWAYS the clean "Team #{tokenId}" — never the stale
  // Go-written name (which was "BBB pass #N"); we only read the doc for the real
  // player attributes. This is what makes OpenSea distinguish Draft Pass # vs
  // Team # correctly (and updates to Team # on the metadata refresh after draft).
  const name = `Team #${tokenId}`;
  let rawAttributes = card.players.map((p, i) => ({ trait_type: `${p.pos}${i + 1}`, value: `${p.team} ${p.pos}` }));
  if (isFirestoreConfigured()) {
    try {
      const snap = await getAdminFirestore().collection('draftTokenMetadata').doc(tokenId).get();
      if (snap.exists) {
        const d = snap.data() as Record<string, unknown>;
        const rawAttrs = (d.Attributes ?? d.attributes ?? []) as Array<Record<string, unknown>>;
        const mapped = rawAttrs
          .map((a) => ({ trait_type: String(a.Trait_Type ?? a.trait_type ?? ''), value: String(a.Value ?? a.value ?? '') }))
          .filter((a) => a.trait_type)
          // Special-draft finalize docs write roster values as dash playerIds
          // ("LAR-WR2") where regular docs write "LAR WR2" — normalize to the
          // space form so OpenSea trait filters don't split into two buckets.
          .map((a) => /^(QB|RB|WR|TE|DST)\d+$/i.test(a.trait_type.trim())
            ? { ...a, value: a.value.trim().split(/[\s-]+/).join(' ') }
            : a);
        if (mapped.length) rawAttributes = mapped;
      }
    } catch { /* keep built */ }
  }

  // Normalize traits for clean OpenSea display + filtering:
  //  - drop the messy free-text LEAGUE-NAME ("BBB #1366") trait,
  //  - stamp clean identity traits (Status / Team # / League #) up front,
  //  - keep Level (JP/HOF/Pro filter), roster slots, and prizes for filtering.
  const leagueNameAttr = rawAttributes.find((a) => /league-?name/i.test(a.trait_type))?.value ?? null;
  const leagueNumber = resolveLeagueNumber(card.image || null, leagueNameAttr);
  // Drop the messy free-text league name AND the stale finalize-doc LEVEL — the
  // authoritative level is card.level (from the chain-anchored index), so an
  // old/collided finalize doc can't show e.g. "Pro" on a real Jackpot token.
  // Drop the finalize-time score/prize traits (frozen at draft close: WEEK-SCORE=0, "SEASON-SC0RE", PRIZES in ETH)
  // and append LIVE ones from the scorer-stamped token doc + the weekly-prize ledger (2026-09-15).
  const STALE = /^(WEEK-?SCORE|SEASON-?SC[O0]RE|RANK|LEAGUE-?RANK|PRIZES)$/i;
  const kept = rawAttributes.filter((a) => !/league-?name/i.test(a.trait_type) && a.trait_type.trim().toUpperCase() !== 'LEVEL' && !STALE.test(a.trait_type.trim()));
  const live: Array<{ trait_type: string; value: string }> = [];
  if (isFirestoreConfigured()) {
    try {
      const db = getAdminFirestore();
      const [tok, win] = await Promise.all([db.collection('draftTokens').doc(tokenId).get(), db.collection('card_winnings').doc(tokenId).get()]);
      let t = (tok.data() ?? {}) as Record<string, unknown>;
      // Wheel/promo seats: the scored record lives under the engine card id (special-…) with RealTokenId = this token.
      // A wheel seat's own token doc is the un-drafted PASS record (LeagueId '', SeasonScore '0'); the scored record is the special card.
      if (t.SeasonScore == null || !t.LeagueId) {
        for (const v of [tokenId, Number(tokenId)]) {
          const q = await db.collection('draftTokens').where('RealTokenId', '==', v).limit(1).get();
          if (!q.empty) { t = q.docs[0].data() as Record<string, unknown>; break; }
        }
      }
      const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
      const season = num(t.SeasonScore), week = num(t.WeekScore), rank = num(t.Rank), leagueRank = num(t.LeagueRank);
      if (season != null) live.push({ trait_type: 'SEASON-SCORE', value: season.toFixed(2) });
      if (week != null) live.push({ trait_type: 'WEEK-SCORE', value: week.toFixed(2) });
      if (rank != null && rank > 0) live.push({ trait_type: 'RANK', value: String(rank) });
      if (leagueRank != null && leagueRank > 0) live.push({ trait_type: 'LEAGUE-RANK', value: String(leagueRank) });
      // PRIZES = what is on the card NOW, "Claimed" once it was all moved off, absent if the card never won.
      let winData = win.data() as Record<string, unknown> | undefined;
      // Seats that had no chain token when awarded are filed under the seat's own id.
      if (!winData && typeof t.CardId === 'string' && t.CardId && t.CardId !== tokenId) winData = (await db.collection('card_winnings').doc(t.CardId).get()).data() as Record<string, unknown> | undefined;
      const label = prizeLabel(winData);
      if (label) live.push({ trait_type: 'PRIZES', value: label });
      // A card with prize history changes when it is claimed — keep its cached copy short so OpenSea's refresh reads the new value.
      // Never won anything: only its score traits move, so OpenSea's crawler can reuse one copy for 6 hours (cost, 2026-12-29).
      headers['cache-control'] = winData ? 'public, max-age=60, s-maxage=120' : 'public, max-age=300, s-maxage=21600';
    } catch { /* traits stay as built */ }
  }
  const attributes = [
    { trait_type: 'Status', value: 'Team' },
    { trait_type: 'Team #', value: tokenId },
    { trait_type: 'Level', value: card.level },
    ...(leagueNumber != null ? [{ trait_type: 'League #', value: String(leagueNumber) }] : []),
    ...kept,
    ...live,
  ];

  // Self-healing stamp keyed by the on-chain id. Awaited (best-effort) so it
  // actually lands in Vercel serverless. Off the hot path. Powers the instant
  // JP/HOF + League # marketplace filters.
  await upsertMarketplaceIndex(tokenId, {
    level: normalizeLevel(card.level),
    levelRaw: card.level,
    leagueNumber,
    status: 'team',
    image: card.image,
    roster: card.players.map((p) => `${p.team} ${p.pos}`),
    // Persist the full structured pick list so future rebuilds are self-contained
    // (no Go dependency). resolveCard captured real picks into card.players.
    players: card.players.map((p) => ({ team: p.team, pos: p.pos, pick: p.pick, bye: p.bye, adp: p.adp })),
  });

  return new Response(JSON.stringify({
    name,
    description: 'A Banana Best Ball IV team — onchain fantasy football on Base.',
    image: card.image,
    attributes,
  }), { status: 200, headers });
}
