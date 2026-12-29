'use client';

import React, { useState } from 'react';
import { useSWRLike } from '@/hooks/useSWRLike';
import { fetchJson } from '@/lib/appApiClient';
import { useDraftRoomUsers } from '@/hooks/useDraftRoomUsers';
import { bananaPlaceholderName } from '@/utils/helpers';
import { AvatarWithBadge } from '@/components/badges/AvatarWithBadge';
import { LineupList } from '@/components/standings/LineupList';
import { money, ordinal, pointsToPass, teamLine } from '@/lib/finals';
import type { HofTrackRow } from '@/app/api/playoffs/hof/route';

interface HofData { live: boolean; started?: boolean; prizes?: number[]; gameweeks: string[]; /** week whose lineups are in the rows */ week?: number; weekStarted?: boolean; rows: HofTrackRow[] }

/**
 * Hall of Fame race: the 1st-place team of every HOF / JackHOF league on one board, Weeks 15–17 added up, top 3 paid.
 * Says outright who is in it and that it has no pods — both were asked in Discord (Boris 2026-12-28).
 */
export function HofTrackModal({ walletAddress, onClose }: { walletAddress?: string | null; onClose: () => void }) {
  const q = useSWRLike<HofData | null>('playoffs-hof', ({ signal }) => fetchJson<HofData>('/api/playoffs/hof', { signal }), { enabled: true, fallbackData: null, revalidateOnFocus: true });
  const data = q.data;
  const rows = data?.rows ?? [];
  const users = useDraftRoomUsers(rows.map((r) => r.owner));
  const [open, setOpen] = useState<string | null>(null);
  const me = (walletAddress || '').toLowerCase();
  const prizes = data?.prizes ?? [3000, 1200, 800];
  const mine = me && data?.started ? rows.filter((r) => r.owner.toLowerCase() === me) : [];
  // Week 17 done for everybody: nothing left to chase.
  const over = data?.week === 17 && !!data.weekStarted && rows.length > 0 && rows.every((r) => r.left === 0);
  // What a team still needs: the lowest paid place above it, then 1st for teams near the top. Money, never a place.
  const needs = (r: HofTrackRow) => {
    if (r.rank <= 1 || over) return [];
    const next = r.rank > prizes.length ? prizes.length : r.rank - 1;
    return Array.from(new Set(r.rank <= 10 ? [next, 1] : [next])).map((place) => ({ win: prizes[place - 1], pts: pointsToPass(rows[place - 1]?.total ?? 0, r.total) }));
  };
  const leftPill = (n: number | null | undefined) => (typeof n === 'number' && n > 0 && data?.weekStarted ? <span className="shrink-0 whitespace-nowrap text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-white/10 text-gray-300 tabular-nums">{n} left</span> : null);
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm" onClick={onClose} role="dialog" aria-modal="true" aria-label="Hall of Fame race">
      <div className="w-full sm:max-w-xl max-h-[88vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl border border-hof/25 bg-[#0f0f15] p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 mb-1">
          <div>
            <h2 className="text-hof text-lg font-semibold tracking-tight">Hall of Fame Race</h2>
            <p className="text-white/60 text-xs mt-0.5">1st {money(prizes[0])} · 2nd {money(prizes[1])} · 3rd {money(prizes[2])}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="w-8 h-8 shrink-0 rounded-full bg-white/[0.06] text-white/60 hover:text-white hover:bg-white/10">✕</button>
        </div>
        <p className="text-white/45 text-[12px] leading-snug mb-3">Only the 1st place team from each HOF and JackHOF league is in this race. No pods: points from Weeks 15, 16 and 17 add up.</p>
        {!data ? (
          <div className="space-y-2">{Array.from({ length: 10 }).map((_, i) => <div key={i} className="h-12 rounded-lg bg-white/[0.03] animate-pulse" />)}</div>
        ) : !data.live ? (
          <p className="text-white/40 text-sm py-8 text-center">The HOF race hasn’t started yet.</p>
        ) : (
          <>
          {mine.length > 0 && (
            <div className="mb-3 rounded-xl border border-hof/30 bg-hof/[0.06] px-3.5 py-3">
              <p className="text-[10px] font-bold uppercase tracking-wider text-hof">{mine.length === 1 ? 'Your team' : `Your teams · ${mine.length}`}</p>
              <div className="divide-y divide-white/[0.06]">
                {mine.slice(0, 3).map((r) => (
                  <div key={r.cardId} className="py-2 last:pb-0">
                    <div className="flex items-end justify-between gap-3">
                      <p className="flex flex-wrap items-baseline gap-x-2"><span className="text-xl font-extrabold text-white leading-none">{ordinal(r.rank)}</span><span className="text-[13px] text-white/60 tabular-nums">{r.total.toFixed(1)} pts</span>{leftPill(r.left)}</p>
                      {r.rank <= prizes.length && <b className="text-green-400 tabular-nums">{money(prizes[r.rank - 1])}</b>}
                    </div>
                    <p className="text-[11px] text-white/45 mt-0.5">{teamLine(r.leagueName, r.token ?? r.cardId)}{r.finals ? ' · also in the Finals' : ''}</p>
                    {needs(r).map((n) => <p key={n.win} className="flex items-center justify-between text-[13px] text-white/75 mt-1"><span>To win <b className="text-green-400">{money(n.win)}</b></span><b className="text-hof tabular-nums">{n.pts.toFixed(1)} pts</b></p>)}
                    {r.rank === 1 && rows[1] && <p className="text-[13px] text-white/75 mt-1">{over ? 'You finished 1st, ' : 'You’re in 1st, '}<b className="text-hof tabular-nums">{(r.total - rows[1].total).toFixed(1)} pts</b> ahead.</p>}
                  </div>
                ))}
              </div>
              {mine.length > 3 && <p className="pt-2 text-[11px] text-white/45">Your other {mine.length - 3} {mine.length - 3 === 1 ? 'team is' : 'teams are'} in the list below.</p>}
            </div>
          )}
          <div className="divide-y divide-white/[0.05]">
            {rows.map((r) => {
              const u = users[r.owner.toLowerCase()];
              const isMe = !!me && r.owner.toLowerCase() === me;
              const paid = data.started && r.rank <= prizes.length;
              const isOpen = open === r.cardId;
              return (
                <div key={r.cardId} className={isMe ? 'bg-banana/[0.06] rounded-lg' : ''}>
                <button type="button" onClick={() => setOpen((cur) => (cur === r.cardId ? null : r.cardId))} aria-expanded={isOpen} className="w-full text-left flex items-center gap-3 py-2.5 px-1 rounded-lg hover:bg-white/[0.04] transition-colors">
                  <span className={`w-7 shrink-0 text-center text-sm font-bold tabular-nums ${paid ? 'text-hof' : 'text-white/35'}`}>{data.started ? r.rank : '–'}</span>
                  <AvatarWithBadge imageUrl={u?.imageUrl ?? null} alt={u?.displayName || 'player'} size={28} equippedBadge={u?.equippedBadge ?? null} ripeness={u?.ripeness ?? null} showBadge={false} useNextImage={false} />
                  <div className="min-w-0 flex-1">
                    <p className={`flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm font-medium ${isMe ? 'text-banana' : 'text-white'}`}><span className="break-words">{u?.displayName || bananaPlaceholderName(r.owner)}</span>{isMe && <span className="text-[10px] text-banana/60">(You)</span>}{paid && <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-hof/15 text-hof">{money(prizes[r.rank - 1])}</span>}{leftPill(r.left)}</p>
                    <p className="text-white/40 text-[11px] break-words">{teamLine(r.leagueName, r.token ?? r.cardId)}</p>
                    {data.started && <p className="text-white/35 text-[11px] tabular-nums">{r.weeks.map((w, i) => ({ w, n: 15 + i })).filter((x) => x.n !== data.week || data.weekStarted).filter((x) => x.n <= (data.week ?? 17)).map((x) => `Wk ${x.n} ${x.w.toFixed(1)}`).join(' · ')}</p>}
                  </div>
                  <span className={`shrink-0 text-sm font-semibold tabular-nums ${paid ? 'text-hof' : 'text-white'}`}>{r.total.toFixed(1)}</span>
                  <span className={`text-white/30 text-xs shrink-0 transition-transform ${isOpen ? 'rotate-90' : ''}`} aria-hidden="true">›</span>
                </button>
                {isOpen && (
                  <div className="mx-1 mb-2 rounded-lg bg-white/[0.03] border border-white/[0.05] px-3 py-2">
                    {data.week ? <p className="text-[10px] text-white/40 mb-1">Week {data.week} lineup</p> : null}
                    <LineupList lineup={r.lineup ?? []} started={!!data.weekStarted} />
                  </div>
                )}
                </div>
              );
            })}
          </div>
          </>
        )}
      </div>
    </div>
  );
}
