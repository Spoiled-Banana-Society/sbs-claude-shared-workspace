'use client';

import React, { useMemo, useState } from 'react';
import { AvatarWithBadge } from '@/components/badges/AvatarWithBadge';
import { Modal } from '@/components/ui/Modal';
import { LineupList } from '@/components/standings/LineupList';
import { useDraftRoomUsers } from '@/hooks/useDraftRoomUsers';
import { useFinals } from '@/hooks/usePlayoffs';
import { finalsPrize, money, nextPrizes, ordinal, teamLine as leagueAndTeam, type FinalsRow } from '@/lib/finals';
import { bananaPlaceholderName } from '@/utils/helpers';

const MINE_SHOWN = 3;
/** Every place that pays, from the same function the board uses. */
const PRIZE_ROWS: Array<[string, number, boolean]> = [
  ...Array.from({ length: 10 }, (_, i): [string, number, boolean] => [ordinal(i + 1), finalsPrize(i + 1), false]),
  ...([[11, 25], [26, 50], [51, 155]] as const).map(([a, b]): [string, number, boolean] => [`${ordinal(a)}–${ordinal(b)}`, finalsPrize(a), true]),
];
const teamLine = (r: FinalsRow) => leagueAndTeam(r.leagueName, r.teamNumber);

/** Places gained or lost since the last score update. */
function Move({ n }: { n: number }) {
  if (!n) return null;
  return <span className={`text-[10px] font-bold tabular-nums whitespace-nowrap ${n > 0 ? 'text-green-400' : 'text-red-400/80'}`} aria-label={n > 0 ? `up ${n}` : `down ${-n}`}>{n > 0 ? '▲' : '▼'}{Math.abs(n)}</span>;
}
function Left({ n }: { n: number | null }) {
  if (n === null || n <= 0) return null;
  return <span className="shrink-0 whitespace-nowrap text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-white/10 text-gray-300 tabular-nums">{n} left</span>;
}

/**
 * The Finals (Week 17): 1st place, then the viewer's own teams, then all 155 (Boris 2026-12-28). Money is what people
 * play for, so distances are to a prize ("To win $760 · 3.2 pts"), never to a place. Before kickoff there are no places
 * or money, just who is in and their players.
 */
export function FinalsBoard({ me }: { me: string }) {
  const { data, loading, live, final } = useFinals();
  const [open, setOpen] = useState<string | null>(null);      // row in the list whose lineup is showing
  const [openTop, setOpenTop] = useState<string | null>(null); // same, for the boxes above the list
  const [allMine, setAllMine] = useState(false);
  const [showPrizes, setShowPrizes] = useState(false);
  const rows = useMemo(() => data?.rows ?? [], [data]);
  const users = useDraftRoomUsers(useMemo(() => Array.from(new Set(rows.map((r) => r.owner))), [rows]));
  const mine = useMemo(() => (me ? rows.filter((r) => r.owner === me) : []), [rows, me]);

  if (!data || !rows.length) {
    return loading
      ? <div className="space-y-2">{Array.from({ length: 10 }).map((_, i) => <div key={i} className="h-14 rounded-lg bg-white/[0.03] animate-pulse" />)}</div>
      : <p className="py-10 text-center text-sm text-white/45">The Finals board isn’t up yet. Check back soon.</p>;
  }
  const { started, official } = data;
  const nameOf = (r: FinalsRow) => users[r.owner]?.displayName || bananaPlaceholderName(r.owner);
  const verb = official ? 'Won' : 'Winning';
  const over = official || final;   // last game done: no more "To win" lines
  const first = rows[0]; const second = rows[1];
  const total = mine.reduce((a, r) => a + finalsPrize(r.rank), 0);
  const kickoff = data.startsAt ? new Date(data.startsAt).toLocaleString('en-US', { weekday: 'long', hour: 'numeric', minute: '2-digit' }) : '';
  const toggleTop = (key: string) => setOpenTop((cur) => (cur === key ? null : key));
  const lineupButton = (key: string) => (
    <button type="button" onClick={() => toggleTop(key)} aria-expanded={openTop === key} className="text-[12px] text-white/60 hover:text-white/85 py-1 whitespace-nowrap">
      {openTop === key ? 'Hide lineup' : 'See lineup'} <span className={`inline-block text-white/35 transition-transform ${openTop === key ? 'rotate-90' : ''}`} aria-hidden="true">›</span>
    </button>
  );
  const best = mine[0]; const others = mine.slice(1); const shownOthers = allMine ? others : others.slice(0, MINE_SHOWN - 1);
  const tile = 'rounded-2xl border px-4 py-3.5 sm:px-5 sm:py-4';

  return (
    <div>
      <div className="mb-3">
        <h2 className="text-xl font-bold text-white leading-tight">The Finals</h2>
        <p className="text-xs text-white/50 mt-0.5">Week 17 · {rows.length} teams · everyone wins at least {money(50)}</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 items-start mb-4">
        {/* 1st place */}
        <section className={`${tile} border-banana/60 bg-gradient-to-b from-banana/[0.16] to-banana/[0.03]`} aria-label="1st place">
          <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider">
            <span className="text-banana">{official ? 'Champion' : '1st place'}</span>
            {started && !official && <span className={live ? 'text-green-400' : 'text-white/40'}>{live ? '● Live' : final ? 'Final · checking scores' : ''}</span>}
          </div>
          {started ? (
            <>
              <div className="flex items-center justify-between gap-3 mt-1.5">
                <div className="min-w-0">
                  <p className="text-lg sm:text-xl font-bold text-white break-words leading-tight">{nameOf(first)}</p>
                  <p className="text-[11px] text-white/45 mt-0.5">{teamLine(first)}</p>
                </div>
                <p className="shrink-0 text-[26px] sm:text-3xl font-extrabold text-green-400 tabular-nums">{money(finalsPrize(1))}</p>
              </div>
              <div className="flex items-center justify-between gap-3 mt-1.5">
                <p className="flex flex-wrap items-center gap-x-1.5 text-[13px] text-white/70"><b className="text-white tabular-nums">{first.score.toFixed(1)} pts</b>{second && <span className="tabular-nums">· {official ? `won by ${(first.score - second.score).toFixed(1)}` : `${(first.score - second.score).toFixed(1)} ahead`}</span>}<Left n={first.left} /></p>
                {lineupButton('first')}
              </div>
              {openTop === 'first' && <div className="mt-2 pt-2 border-t border-white/[0.08]"><LineupList lineup={first.lineup} started /></div>}
            </>
          ) : (
            <div className="flex items-center justify-between gap-3 mt-1.5">
              <p className="text-sm text-white/70">{kickoff ? <>Starts <span className="text-white font-semibold">{kickoff}</span></> : 'Starts this week'}</p>
              <p className="shrink-0 text-[26px] sm:text-3xl font-extrabold text-green-400">{money(finalsPrize(1))}</p>
            </div>
          )}
          <button type="button" onClick={() => setShowPrizes(true)} className="mt-2.5 w-full border-t border-white/[0.08] pt-2.5 text-left text-[13px] font-semibold text-banana hover:brightness-110">See all prizes <span aria-hidden="true">›</span></button>
        </section>

        {/* The viewer's teams */}
        {best && (
          <section className={`${tile} border-white/[0.14] bg-white/[0.035]`} aria-label="Your teams">
            <p className="text-[10px] font-bold uppercase tracking-wider text-banana">{mine.length === 1 ? 'Your team' : started ? 'Your best team' : `Your teams · ${mine.length}`}</p>
            {started ? (
              <>
                <p className="text-[11px] text-white/45 mt-0.5">{teamLine(best)}</p>
                <div className="flex items-end justify-between gap-3 mt-1">
                  <p className="flex flex-wrap items-baseline gap-x-2"><span className="text-[26px] font-extrabold text-white leading-none">{ordinal(best.rank)}</span><Move n={best.move} /><span className="text-sm text-white/60 tabular-nums">{best.score.toFixed(1)} pts</span><Left n={best.left} /></p>
                  <p className="shrink-0 text-right"><span className="block text-[10px] uppercase tracking-wider text-white/50">{verb}</span><span className="block text-xl font-extrabold text-green-400 tabular-nums leading-tight">{money(finalsPrize(best.rank))}</span></p>
                </div>
                {!over && nextPrizes(best, rows).length > 0 && (
                  <div className="mt-2.5 pt-2 border-t border-white/[0.08] space-y-1">
                    {nextPrizes(best, rows).map((n) => (
                      <p key={n.win} className="flex items-center justify-between text-sm text-white/75"><span>To win <b className="text-green-400">{money(n.win)}</b></span><b className="text-banana tabular-nums">{n.pts.toFixed(1)} pts</b></p>
                    ))}
                  </div>
                )}
                {best.rank === 1 && second && !over && <p className="mt-2.5 pt-2 border-t border-white/[0.08] text-sm text-white/75">You’re in 1st, <b className="text-banana tabular-nums">{(best.score - second.score).toFixed(1)} pts</b> ahead.</p>}
                <div className="mt-1">{lineupButton(`me-${best.cardId}`)}</div>
                {openTop === `me-${best.cardId}` && <div className="mt-1"><LineupList lineup={best.lineup} started /></div>}
                {others.length > 0 && (
                  <div className="mt-2 pt-2 border-t border-white/[0.08]">
                    <p className="text-[11px] text-white/45">Your other {others.length === 1 ? 'team' : 'teams'}</p>
                    {shownOthers.map((r) => { const need = over ? undefined : nextPrizes(r, rows)[0]; return (
                      <div key={r.cardId}>
                        <button type="button" onClick={() => toggleTop(`me-${r.cardId}`)} aria-expanded={openTop === `me-${r.cardId}`} className="w-full flex items-center gap-3 py-2 text-left">
                          <span className="w-12 shrink-0"><b className="block text-sm text-white">{ordinal(r.rank)}</b><Move n={r.move} /></span>
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-center gap-x-1.5 text-[13px] text-white/80 tabular-nums">{r.score.toFixed(1)} pts <Left n={r.left} /></span>
                            <span className="block text-[11px] text-white/45 break-words">{teamLine(r)}</span>
                          </span>
                          <span className="shrink-0 text-right"><b className="block text-sm text-green-400 tabular-nums">{money(finalsPrize(r.rank))}</b>{need && <span className="block text-[10px] text-white/50 tabular-nums whitespace-nowrap">{need.pts.toFixed(1)} pts to {money(need.win)}</span>}</span>
                          <span className={`text-white/30 text-xs transition-transform ${openTop === `me-${r.cardId}` ? 'rotate-90' : ''}`} aria-hidden="true">›</span>
                        </button>
                        {openTop === `me-${r.cardId}` && <div className="pb-2"><LineupList lineup={r.lineup} started /></div>}
                      </div>
                    ); })}
                    {others.length > MINE_SHOWN - 1 && <button type="button" onClick={() => setAllMine((v) => !v)} className="text-[12px] font-semibold text-banana py-1">{allMine ? 'Show fewer' : `See all ${mine.length} teams ›`}</button>}
                    <p className="flex items-center justify-between mt-1.5 pt-2 border-t border-white/[0.08] text-sm font-bold text-white"><span>{official ? 'You won' : 'If it ended now'}</span><span className="text-green-400 tabular-nums">{money(total)}</span></p>
                  </div>
                )}
              </>
            ) : (
              <div className="mt-1">
                {(allMine ? mine : mine.slice(0, MINE_SHOWN)).map((r) => (
                  <div key={r.cardId}>
                    <button type="button" onClick={() => toggleTop(`me-${r.cardId}`)} aria-expanded={openTop === `me-${r.cardId}`} className="w-full flex items-center justify-between gap-3 py-1.5 text-left text-[13px] text-white/80">
                      <span className="min-w-0 break-words">{teamLine(r)}</span><span className={`text-white/35 transition-transform ${openTop === `me-${r.cardId}` ? 'rotate-90' : ''}`} aria-hidden="true">›</span>
                    </button>
                    {openTop === `me-${r.cardId}` && <div className="pb-2"><LineupList lineup={r.lineup} started={false} /></div>}
                  </div>
                ))}
                {mine.length > MINE_SHOWN && <button type="button" onClick={() => setAllMine((v) => !v)} className="text-[12px] font-semibold text-banana py-1">{allMine ? 'Show fewer' : `See all ${mine.length} teams ›`}</button>}
                <p className="mt-1.5 pt-2 border-t border-white/[0.08] text-[13px] text-white/70">You’re guaranteed at least <b className="text-green-400">{money(mine.length * finalsPrize(155))}</b>.</p>
              </div>
            )}
          </section>
        )}
      </div>

      <Modal isOpen={showPrizes} onClose={() => setShowPrizes(false)} title="Finals prizes" size="sm" sheetOnMobile>
        <ul className="-my-2 divide-y divide-white/[0.06]">
          {PRIZE_ROWS.map(([place, prize, each]) => (
            <li key={place} className="flex items-center justify-between py-2.5 text-[15px]">
              <span className="text-white/80">{place}</span>
              <span className="tabular-nums"><b className="text-green-400">{money(prize)}</b>{each && <span className="ml-1 text-xs text-white/45">each</span>}</span>
            </li>
          ))}
        </ul>
      </Modal>

      {/* Everyone */}
      <div className="rounded-xl border border-white/[0.06] overflow-hidden">
        <div className="flex items-center gap-2.5 px-3 sm:px-4 py-2.5 bg-white/[0.03] border-b border-white/[0.06] text-[10px] uppercase tracking-wider text-white/35 font-medium">
          <span className="w-8 shrink-0">#</span><span className="flex-1">Team</span>
          {started && <><span className="hidden sm:block w-14 text-right">Pts</span><span className="sm:w-[72px] text-right">{verb}</span></>}
        </div>
        <div className="divide-y divide-white/[0.04]">
          {rows.map((r) => {
            const isMe = !!me && r.owner === me; const u = users[r.owner]; const isOpen = open === r.cardId;
            return (
              <div key={r.cardId} className={isMe ? 'bg-banana/[0.07]' : ''}>
                <button type="button" onClick={() => setOpen((cur) => (cur === r.cardId ? null : r.cardId))} aria-expanded={isOpen} className="w-full flex items-center gap-2.5 px-3 sm:px-4 py-2.5 text-left hover:bg-white/[0.04] transition-colors">
                  <span className="w-8 shrink-0"><span className={`block text-sm tabular-nums ${started && r.rank <= 10 ? 'text-white font-semibold' : 'text-white/45'}`}>{started ? r.rank : '–'}</span><Move n={r.move} /></span>
                  <AvatarWithBadge imageUrl={u?.imageUrl ?? null} alt={u?.displayName || 'player'} size={26} equippedBadge={u?.equippedBadge ?? null} ripeness={u?.ripeness ?? null} showBadge={false} useNextImage={false} />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5"><span className={`text-sm font-medium break-words ${isMe ? 'text-banana' : 'text-white'}`}>{nameOf(r)}</span>{isMe && <span className="text-[10px] text-banana/60">(You)</span>}{started && <Left n={r.left} />}</span>
                    <span className="block text-[11px] text-white/45 break-words">{teamLine(r)}</span>
                  </span>
                  {started ? (
                    // Phone: money over points in one column, so the team line stays on one line. Wider: two columns.
                    <span className="shrink-0 flex flex-col-reverse sm:flex-row sm:items-center text-right tabular-nums">
                      <span className="sm:w-14 text-[12px] sm:text-[13px] text-white/60 sm:text-white/75">{r.score.toFixed(1)}<span className="sm:hidden"> pts</span></span>
                      <b className="sm:w-[72px] text-sm sm:text-[13px] text-green-400">{money(finalsPrize(r.rank))}</b>
                    </span>
                  ) : <span className={`text-white/30 text-xs transition-transform ${isOpen ? 'rotate-90' : ''}`} aria-hidden="true">›</span>}
                </button>
                {isOpen && <div className="mx-3 sm:mx-4 mb-3 rounded-lg bg-white/[0.03] border border-white/[0.05] px-3 py-2 sm:max-w-md"><LineupList lineup={r.lineup} started={started} /></div>}
              </div>
            );
          })}
        </div>
      </div>
      <p className="text-white/35 text-[11px] text-center py-3">Tap a team to see its lineup{started && !over ? '. Scores update about every 10 minutes during games.' : '.'}</p>
    </div>
  );
}
