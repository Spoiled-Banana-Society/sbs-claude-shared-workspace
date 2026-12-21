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
 * One short line for a team on My Pods (Boris 2026-12-21 — Kiely was typing these out by hand for 11 pods):
 * "Clinched" · "Out of reach" · "Out if KC RB1 scores 14.0+" · "In with 18.2+ from KC RB1".
 * Every number assumes nothing else changes; lines never name other owners, so they need no lookups.
 */
export function podVerdict(me: PodMathRow, rows: PodMathRow[], advance: number): PodVerdict {
  const o = podOutlook(me, rows, advance);
  if (o.status === 'clinched') return { status: 'clinched', line: 'Clinched' };
  if (o.status === 'out') return { status: 'out', line: 'Out of reach' };
  const f = (n: number) => n.toFixed(1);
  if (me.rank <= advance) {
    const k = advance - me.rank + 1;                       // teams that must pass me before I drop out
    const routes = o.threats.filter((t) => t.need && t.need.score <= BIG).sort((a, b) => a.need!.score - b.need!.score);
    const murky = o.threats.filter((t) => !t.need).length;  // could pass, but not through one player alone
    if (routes.length + murky < k) return { status: 'open', line: 'Safe barring a 40+ point game against you' };
    if (routes.length < k) return { status: 'open', line: k === 1 ? 'In the top 2, one team can still pass you' : 'In the top 2 unless two teams pass you' };
    const pick = routes.slice(0, k); const players = Array.from(new Set(pick.map((t) => t.need!.player)));
    if (k === 1) return { status: 'open', line: `Out if ${pick[0].need!.player} scores ${f(pick[0].need!.score)}+` };
    if (players.length === 1) return { status: 'open', line: `Out if ${players[0]} scores ${f(Math.max(...pick.map((t) => t.need!.score)))}+` };
    return { status: 'open', line: `Out only if ${pick.map((t) => `${t.need!.player} ${f(t.need!.score)}+`).join(' and ')}` };
  }
  // Chasing: beating the team in the last advancing spot beats everyone between us too (if nothing else changes).
  const cut = rows.find((r) => r.rank === advance);
  if (cut) {
    const need = needsFrom(me, cut);
    if (need && need.score <= BIG) return { status: 'open', line: `In with ${f(need.score)}+ from ${need.player}` };
  }
  // Mathematically alive, but no single player gets there with a realistic score — keep the line short.
  return { status: 'open', line: 'Long shot' };
}
