import { rosterTeam } from '@/lib/playersLeft';
import type { LineupPlayer } from '@/lib/finals';

type CardRoster = Record<string, Array<{ ScoreWeek?: number; PlayerId?: string; Team?: string; IsUsedInCardScore?: boolean }>>;

/** One scored card's lineup for a week, plus how many of its players still have a game to play (null = unknown). HOF and KFFL boards. */
export function weekLineup(card: unknown, teamsLeft: Set<string> | null): { left: number | null; lineup: LineupPlayer[] } {
  const R = (card as { Roster?: CardRoster } | undefined)?.Roster ?? {};
  const lineup: LineupPlayer[] = []; let left = 0;
  for (const pos of ['QB', 'RB', 'WR', 'TE', 'DST']) for (const p of R[pos] ?? []) {
    const toPlay = !!teamsLeft && teamsLeft.has(rosterTeam(p)); if (toPlay) left++;
    lineup.push({ pos, player: String(p?.PlayerId ?? '').replace('-', ' '), score: Math.round(Number(p?.ScoreWeek ?? 0) * 100) / 100, ...(toPlay ? { toPlay: true } : {}), ...(p?.IsUsedInCardScore ? { used: true } : {}) });
  }
  return { left: teamsLeft ? left : null, lineup };
}
