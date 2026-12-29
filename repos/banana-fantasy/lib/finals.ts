/**
 * The Finals (Week 17, 2026): 155 teams on one board, everyone paid. Prizes and the "To win $X" math, shared by the
 * server snapshot and the screens, so a team card, the board and My Teams can never disagree (Boris 2026-12-28).
 */
export const FINALS_GAMEWEEK = '2026REG-17';
export const isFinalsWeek = (gameweek: string): boolean => gameweek === FINALS_GAMEWEEK;

const TOP_TEN = [25000, 6500, 3800, 2300, 1750, 1450, 1250, 1050, 900, 760];
/** What a place pays: 1st–10th above, 11–25 $200, 26–50 $100, 51–155 $50. */
export function finalsPrize(rank: number): number {
  if (!Number.isInteger(rank) || rank < 1) return 0;
  if (rank <= 10) return TOP_TEN[rank - 1];
  return rank <= 25 ? 200 : rank <= 50 ? 100 : rank <= 155 ? 50 : 0;
}

export interface LineupPlayer { pos: string; /** "DET RB1" */ player: string; score: number; /** NFL game not final yet */ toPlay?: boolean; /** counts toward the score right now */ used?: boolean; /** % of the 155 finals teams that have him */ own?: number }
export interface FinalsRow { cardId: string; teamNumber: string; owner: string; leagueName: string; level: string; rank: number; score: number; left: number | null; /** places gained (+) or lost (−) since the previous score update */ move: number; hof: boolean; lineup: LineupPlayer[] }
export interface FinalsData { v: string; gameweek: string; started: boolean; /** first kickoff (ISO), for the wait before any points */ startsAt: string | null; /** every score re-checked and the result official: "Winning" becomes "Won" */ official: boolean; rows: FinalsRow[] }

/** Points a team needs to get past `target`: scores have two decimals, so round UP to one and never say 0.0. */
export function pointsToPass(target: number, mine: number): number {
  return Math.max(0.1, Math.ceil((target - mine + 0.001) * 10) / 10);
}

/** What it takes to win more: the next bigger prize, plus 1st place for teams in the top 10. Money, never a place. */
export function nextPrizes(me: { rank: number; score: number }, rows: Array<{ rank: number; score: number }>): Array<{ win: number; pts: number }> {
  if (me.rank <= 1) return [];
  const mine = finalsPrize(me.rank);
  const next = rows.filter((r) => r.rank < me.rank && finalsPrize(r.rank) > mine).sort((a, b) => b.rank - a.rank)[0];
  if (!next) return [];
  const out = [{ win: finalsPrize(next.rank), pts: pointsToPass(next.score, me.score) }];
  const first = rows.find((r) => r.rank === 1);
  if (first && me.rank <= 10 && next.rank !== 1) out.push({ win: finalsPrize(1), pts: pointsToPass(first.score, me.score) });
  return out;
}

export const money = (n: number): string => `$${Math.round(n).toLocaleString('en-US')}`;
export function ordinal(n: number): string {
  const h = n % 100, d = n % 10;
  return `${n}${h >= 11 && h <= 13 ? 'th' : d === 1 ? 'st' : d === 2 ? 'nd' : d === 3 ? 'rd' : 'th'}`;
}
/** "BBB #675 · Team #7593"; a wheel or promo seat with no card number shows just its league, never an internal id. */
export const teamLine = (leagueName: string, no: string | null | undefined): string => (no && /^\d{1,7}$/.test(no) ? `${leagueName} · Team #${no}` : leagueName);
