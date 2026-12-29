'use client';

import React from 'react';
import { POSITION_COLORS } from '@/lib/draftRoomConstants';
import type { LineupPlayer } from '@/lib/finals';

const colorOf = (pos: string) => POSITION_COLORS[pos] ?? '#94a3b8';
/** "DET RB1" → "RB1 DET" (position first, like everywhere else on the site). */
const label = (player: string) => { const [team, slot] = player.split(' '); return slot ? `${slot} ${team}` : player; };

/**
 * One team's players for the Finals and HOF boards: the ones counting right now on top, the rest under them. `own` is
 * how many of the finals teams have him; it is what separates teams once everybody is on one board.
 */
export function LineupList({ lineup, started }: { lineup: LineupPlayer[]; started: boolean }) {
  if (!lineup.length) return <p className="text-white/40 text-xs py-1">Lineup not available.</p>;
  const showOwn = lineup.some((p) => typeof p.own === 'number');
  const counting = started ? lineup.filter((p) => p.used && p.score > 0) : [];
  const rest = lineup.filter((p) => !counting.includes(p));
  const row = (p: LineupPlayer, k: number, dim: boolean) => (
    <div key={`${p.player}-${k}`} className="flex items-center py-[3px] text-xs">
      <span className={`font-bold text-[11px] px-1.5 py-0.5 rounded whitespace-nowrap ${dim ? 'opacity-70' : ''}`} style={{ color: colorOf(p.pos), backgroundColor: `${colorOf(p.pos)}22` }}>{label(p.player)}</span>
      {showOwn && <span className="ml-auto w-12 text-right tabular-nums text-white/45">{p.own}%</span>}
      {started && (
        <span className={`${showOwn ? '' : 'ml-auto'} w-16 text-right tabular-nums ${p.toPlay && p.score === 0 ? 'text-[10px] text-white/40' : dim ? 'text-white/45' : 'font-semibold text-white'}`}>
          {p.toPlay && p.score === 0 ? 'to play' : p.score.toFixed(1)}
        </span>
      )}
    </div>
  );
  const head = (text: string, first: boolean) => (
    <div className={`flex items-center text-[10px] uppercase tracking-wider text-white/35 font-medium pb-1 ${first ? '' : 'mt-2 pt-2 border-t border-white/[0.06]'}`}>
      <span>{text}</span>
      {first && showOwn && <span className="ml-auto w-12 text-right">Owned</span>}
      {first && started && <span className={`${showOwn ? '' : 'ml-auto'} w-16 text-right`}>Pts</span>}
    </div>
  );
  return (
    <div>
      {counting.length > 0 && <>{head('Counting', true)}{counting.map((p, k) => row(p, k, false))}</>}
      {rest.length > 0 && <>{head(started ? (counting.length ? 'Not counting' : 'Players') : 'Players', counting.length === 0)}{rest.map((p, k) => row(p, k, counting.length > 0))}</>}
    </div>
  );
}
