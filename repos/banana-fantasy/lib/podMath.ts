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
 * If `a` has exactly ONE player left that `b` doesn't, the score that player needs for `a` to finish ahead of `b`,
 * everything else staying where it is. null = not that simple (several players, or it can't happen that way).
 */
export function needsFrom(a: PodMathRow, b: PodMathRow): { player: string; score: number } | null {
  const inB = new Set(leftOf(b).map((l) => l.player)); const own = leftOf(a).filter((l) => !inB.has(l.player));
  if (own.length !== 1) return null;
  const p = own[0]; const bTotal = lineupTotal(b.lineup);
  for (let y = p.score; y <= p.score + HIGH + 1e-9; y += 0.1) {
    const v = Math.round(y * 10) / 10;
    if (lineupTotal(a.lineup, new Map([[p.player, v]])) > bTotal + 1e-9) return { player: p.player, score: v };
  }
  return null;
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
