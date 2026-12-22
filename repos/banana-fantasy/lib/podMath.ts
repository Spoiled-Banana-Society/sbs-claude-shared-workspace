/**
 * "What has to happen" math for a playoff pod (Boris 2026-12-21, after OD: "my head is hurting with the math").
 * Pure functions over the pod rows the popup already has — no requests, no cost.
 *
 * Scoring rule (season-runner espn-scorer.mjs scoreCard — keep in step with it): a team's week = best DST + best QB +
 * best 2 RB + best TE + best 2 WR + one FLEX (the best of the remaining RB / TE / WR). So a player still to play only
 * adds what he scores ABOVE the teammate he would push out of the lineup.
 */
export interface PodLineupItem { pos: string; player: string; score: number; toPlay?: boolean }
export interface PodMathRow { cardId: string; score: number; rank: number; lineup: PodLineupItem[] }

const top = (xs: number[], n: number) => [...xs].sort((a, b) => b - a).slice(0, n);
/** Team total for a lineup, optionally with some players' scores replaced (player → score). */
export function lineupTotal(lineup: PodLineupItem[], override?: Map<string, number>): number {
  const of = (pos: string) => lineup.filter((l) => l.pos === pos).map((l) => (override?.has(l.player) ? (override.get(l.player) as number) : l.score)).sort((a, b) => b - a);
  const dst = of('DST'), qb = of('QB'), rb = of('RB'), te = of('TE'), wr = of('WR');
  const flexPool = [...rb.slice(2), ...te.slice(1), ...wr.slice(2)];
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  return sum(top(dst, 1)) + sum(top(qb, 1)) + sum(rb.slice(0, 2)) + sum(te.slice(0, 1)) + sum(wr.slice(0, 2)) + (flexPool.length ? Math.max(...flexPool) : 0);
}

export const leftOf = (row: PodMathRow): PodLineupItem[] => row.lineup.filter((l) => l.toPlay);

const HIGH = 60;   // more than any one player realistically adds from here
const LOW = 6;     // a defense or QB can finish a little below where he is now

/** Score a player must reach before he adds anything to his team (0 = every point counts). */
export function countsAbove(row: PodMathRow, player: string): number {
  const cur = row.lineup.find((l) => l.player === player)?.score ?? 0;
  const base = lineupTotal(row.lineup);
  const gain = lineupTotal(row.lineup, new Map([[player, cur + HIGH]])) - base;
  return Math.max(0, Math.round((cur + HIGH - gain) * 100) / 100);
}

/** Could `a` still finish strictly ahead of `b`? Tries a's own players high, b's own players low, shared players both ways. */
export function canFinishAhead(a: PodMathRow, b: PodMathRow): boolean {
  const la = leftOf(a), lb = leftOf(b); const inB = new Set(lb.map((l) => l.player)); const inA = new Set(la.map((l) => l.player));
  const shared = la.filter((l) => inB.has(l.player)).map((l) => l.player).slice(0, 6);
  const curOf = (p: string) => (a.lineup.find((l) => l.player === p) ?? b.lineup.find((l) => l.player === p))?.score ?? 0;
  for (let mask = 0; mask < 1 << shared.length; mask++) {
    const o = new Map<string, number>();
    for (const l of la) if (!inB.has(l.player)) o.set(l.player, l.score + HIGH);
    for (const l of lb) if (!inA.has(l.player)) o.set(l.player, l.score - LOW);
    shared.forEach((p, i) => o.set(p, mask & (1 << i) ? curOf(p) + HIGH : curOf(p) - LOW));
    if (lineupTotal(a.lineup, o) > lineupTotal(b.lineup, o) + 1e-9) return true;
  }
  return false;
}

/**
 * The easiest single-player way for `a` to finish ahead of `b`: for each player `a` still has, the lowest score that
 * does it with everything else staying where it is. A player BOTH teams have gets the same score on both sides — he
 * can still decide it, because each team only gains what he scores above the teammate he replaces there.
 * null = no single player can do it alone.
 */
export function needsFrom(a: PodMathRow, b: PodMathRow): { player: string; score: number } | null {
  let best: { player: string; score: number } | null = null;
  for (const p of leftOf(a)) {
    // a's edge over b never shrinks-then-grows as this one player scores more (each side just adds what he scores above
    // its own threshold), so if the top of the range doesn't do it nothing does, and otherwise we can halve our way down.
    const ahead = (v: number) => { const o = new Map([[p.player, v]]); return lineupTotal(a.lineup, o) > lineupTotal(b.lineup, o) + 1e-9; };
    const lo0 = Math.round(p.score * 10); const hi0 = lo0 + HIGH * 10;      // tenths of a point
    if (!ahead(hi0 / 10)) continue;
    let lo = lo0, hi = hi0;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (ahead(mid / 10)) hi = mid; else lo = mid + 1; }
    const v = lo / 10;
    if (!best || v < best.score) best = { player: p.player, score: v };
  }
  return best;
}

export interface PodOutlook {
  status: 'clinched' | 'out' | 'open';
  /** teams that can still finish ahead of this one (only those currently behind it) */
  threats: Array<{ row: PodMathRow; back: number; need: { player: string; score: number } | null; left: string[] }>;
  /** teams currently ahead that this one can still pass */
  targets: Array<{ row: PodMathRow; back: number; need: { player: string; score: number } | null }>;
}
export function podOutlook(me: PodMathRow, rows: PodMathRow[], advance: number): PodOutlook {
  const others = rows.filter((r) => r.cardId !== me.cardId);
  const ahead = others.filter((r) => r.rank < me.rank), behind = others.filter((r) => r.rank > me.rank);
  const threats = behind.filter((r) => canFinishAhead(r, me));
  const catchable = ahead.filter((r) => canFinishAhead(me, r));
  const couldBeAbove = ahead.length + threats.length;                 // everyone who might end the week above me
  const surelyAbove = ahead.length - catchable.length;                // ahead now and I can't reach them
  const status = couldBeAbove <= advance - 1 ? 'clinched' : surelyAbove >= advance ? 'out' : 'open';
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    status,
    threats: threats.map((r) => ({ row: r, back: r2(me.score - r.score), need: needsFrom(r, me), left: leftOf(r).map((l) => l.player) })),
    targets: catchable.map((r) => ({ row: r, back: r2(r.score - me.score), need: needsFrom(me, r) })),
  };
}

/**
 * True once the week is down to its last game or two: someone still has a player to come, and no team has more than
 * one game's worth (7 = every slot of a single NFL team). Earlier than that there are too many combinations to sum up.
 */
export function isLateWeek(rows: PodMathRow[], started: boolean): boolean {
  return started && rows.length > 0 && rows.every((r) => leftOf(r).length <= 7) && rows.some((r) => leftOf(r).length > 0);
}

export interface PodVerdict { status: 'clinched' | 'out' | 'open'; line: string }
const BIG = 40;   // one player needing more than this is not a realistic route
/**
 * EVERY single-player score that moves `me` across the line, everything else staying put: for a team in an advancing spot
 * the scores that knock it out, for a chasing team the scores that get it in. Each is checked against the WHOLE pod
 * (a player several teams share lifts all of them), lowest score first. Vertig0, 2026-12-21: the line used to name only
 * the easiest one, so "Out if NE DST 9.8+" hid that KC RB1 17.4+ knocked him out too.
 */
export function crossings(me: PodMathRow, rows: PodMathRow[], advance: number): Array<{ player: string; score: number }> {
  const inNow = me.rank <= advance; const out: Array<{ player: string; score: number }> = []; const seen = new Set<string>();
  for (const r of rows) for (const l of leftOf(r)) {
    if (seen.has(l.player)) continue; seen.add(l.player);
    // A team's total as this one player's score grows: flat until he beats the teammate he'd replace, then point for point.
    const lines = rows.map((x) => { const has = x.lineup.some((y) => y.player === l.player && y.toPlay); return { id: x.cardId, base: lineupTotal(x.lineup), from: has ? countsAbove(x, l.player) : Infinity }; });
    const at = (z: { base: number; from: number }, v: number) => z.base + Math.max(0, v - z.from);
    const mine = lines.find((z) => z.id === me.cardId); if (!mine) continue;
    for (let t = Math.max(1, Math.ceil(l.score * 10 - 1e-9)); t <= BIG * 10; t++) {
      const v = t / 10; const m = at(mine, v); let above = 0;
      for (const z of lines) if (z !== mine && (inNow ? at(z, v) > m + 1e-6 : at(z, v) >= m - 1e-6)) above++;
      if (inNow ? above >= advance : above < advance) { out.push({ player: l.player, score: v }); break; }
    }
  }
  return out.sort((a, b) => a.score - b.score);
}
/**
 * One short line for a team on My Pods (Boris 2026-12-21, after Kiely typed these out by hand for 11 pods):
 * "Clinched" · "Out of reach" · "Out if NE DST 9.8+ or KC RB1 17.4+" · "In with 17.8+ from KC RB1".
 * Every number assumes nothing else changes; lines never name other owners, so they need no lookups.
 */
export function podVerdict(me: PodMathRow, rows: PodMathRow[], advance: number): PodVerdict {
  const o = podOutlook(me, rows, advance);
  if (o.status === 'clinched') return { status: 'clinched', line: 'Clinched' };
  if (o.status === 'out') return { status: 'out', line: 'Out of reach' };
  const item = (x: { player: string; score: number }) => `${x.player} ${x.score.toFixed(1)}+`;
  const list = (xs: Array<{ player: string; score: number }>) => { const a = xs.slice(0, 3).map(item); if (xs.length > 3) a.push('more'); return a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} or ${a[a.length - 1]}`; };
  const ways = crossings(me, rows, advance);
  if (me.rank > advance) {
    if (!ways.length) return { status: 'open', line: 'Long shot' };
    return { status: 'open', line: ways.length === 1 ? `In with ${ways[0].score.toFixed(1)}+ from ${ways[0].player}` : `In with ${list(ways)}` };
  }
  const k = advance - me.rank + 1;                         // teams that must pass me before I drop out
  if (k === 1 && ways.length) return { status: 'open', line: ways.length === 1 ? `Out if ${ways[0].player} scores ${ways[0].score.toFixed(1)}+` : `Out if ${list(ways)}` };
  // Two teams have to pass me. Name the closest routes, never "only if": any two of them will do.
  const routes = o.threats.filter((t) => t.need && t.need.score <= BIG).sort((a, b) => a.need!.score - b.need!.score);
  const combos = o.threats.filter((t) => !(t.need && t.need.score <= BIG) && t.left.length > 1 && t.back <= 15 * t.left.length).length;
  if (k > 1 && routes.length === 2 && combos === 0 && !ways.length) return { status: 'open', line: `Out only if ${routes.map((t) => item(t.need!)).join(' and ')}` };
  if (k > 1 && routes.length + combos >= k) {
    const close = Array.from(new Map(routes.map((t) => [t.need!.player, t.need!] as const).reverse()).values()).reverse().slice(0, 2);
    return { status: 'open', line: `Out if two teams pass you${close.length ? `. Closest: ${close.map(item).join(', ')}` : ''}` };
  }
  return { status: 'open', line: combos ? 'Safe unless several players go off against you' : 'Safe barring a 40+ point game against you' };
}
