'use client';

import React, { useState } from 'react';
import { usePrivy } from '@privy-io/react-auth';
import { useSWRLike } from '@/hooks/useSWRLike';
import { fetchJson } from '@/lib/appApiClient';
import { useDraftRoomUsers } from '@/hooks/useDraftRoomUsers';
import { bananaPlaceholderName } from '@/utils/helpers';
import { AvatarWithBadge } from '@/components/badges/AvatarWithBadge';
import { LineupList } from '@/components/standings/LineupList';
import { ordinal, pointsToPass, teamLine } from '@/lib/finals';
import type { KfflRow } from '@/app/api/playoffs/kffl/route';

interface KfflData { name: string; started: boolean; gameweeks: string[]; week?: number; weekStarted?: boolean; rows: KfflRow[] }

/** KFFL private playoff board: top 3 of each KFFL league, Weeks 15–17 combined, no eliminations. Members only.
 *  Same layout as the HOF race (viewer's teams on top, tap a team for its lineup), without money: KFFL runs its own prizes. */
export function KfflModal({ walletAddress, onClose }: { walletAddress?: string | null; onClose: () => void }) {
  const privy = usePrivy();
  const q = useSWRLike<KfflData | null>('playoffs-kffl', async ({ signal }) => {
    const token = await privy.getAccessToken();
    return fetchJson<KfflData>('/api/playoffs/kffl', { signal, headers: token ? { Authorization: `Bearer ${token}` } : undefined });
  }, { enabled: true, fallbackData: null, revalidateOnFocus: true });
  const data = q.data;
  const users = useDraftRoomUsers((data?.rows ?? []).map((r) => r.owner));
  const me = (walletAddress || '').toLowerCase();
  const [open, setOpen] = useState<string | null>(null);
  const rows = data?.rows ?? [];
  const mine = me && data?.started ? rows.filter((r) => r.owner.toLowerCase() === me) : [];
  const over = data?.week === 17 && !!data.weekStarted && rows.length > 0 && rows.every((r) => r.left === 0);
  const leftPill = (n: number | null | undefined) => (typeof n === 'number' && n > 0 && data?.weekStarted ? <span className="shrink-0 whitespace-nowrap text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-white/10 text-gray-300 tabular-nums">{n} left</span> : null);
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm" onClick={onClose} role="dialog" aria-modal="true" aria-label="KFFL Playoffs">
      <div className="w-full sm:max-w-xl max-h-[88vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl border border-white/10 bg-[#0f0f15] p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 mb-1">
          <div>
            <h2 className="text-white text-lg font-semibold tracking-tight">KFFL Playoffs</h2>
            <p className="text-white/45 text-xs mt-0.5">Top 3 from each KFFL league · Weeks 15–17 combined · no eliminations</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="w-8 h-8 shrink-0 rounded-full bg-white/[0.06] text-white/60 hover:text-white hover:bg-white/10">✕</button>
        </div>
        <p className="text-white/35 text-[11px] mb-3">{data && !data.started ? 'Everyone starts at 0. Points add up across all three weeks.' : 'Total = Week 15 + Week 16 + Week 17.'} Private to KFFL members.</p>
        {!data ? (
          q.error ? <p className="text-white/40 text-sm py-8 text-center">Couldn’t load the KFFL board. Close and try again.</p>
            : <div className="space-y-2">{Array.from({ length: 10 }).map((_, i) => <div key={i} className="h-12 rounded-lg bg-white/[0.03] animate-pulse" />)}</div>
        ) : (
          <>
          {mine.length > 0 && (
            <div className="mb-3 rounded-xl border border-banana/30 bg-banana/[0.06] px-3.5 py-3">
              <p className="text-[10px] font-bold uppercase tracking-wider text-banana">{mine.length === 1 ? 'Your team' : `Your teams · ${mine.length}`}</p>
              <div className="divide-y divide-white/[0.06]">
                {mine.map((r) => (
                  <div key={r.cardId} className="py-2 last:pb-0">
                    <p className="flex flex-wrap items-baseline gap-x-2"><span className="text-xl font-extrabold text-white leading-none">{ordinal(r.rank)}</span><span className="text-[13px] text-white/60 tabular-nums">{r.total.toFixed(1)} pts</span>{leftPill(r.left)}</p>
                    <p className="text-[11px] text-white/45 mt-0.5">{teamLine(r.leagueName, r.token ?? r.cardId)}</p>
                    {r.rank > 1 && !over && <p className="flex items-center justify-between text-[13px] text-white/75 mt-1"><span>To take 1st</span><b className="text-banana tabular-nums">{pointsToPass(rows[0].total, r.total).toFixed(1)} pts</b></p>}
                    {r.rank === 1 && rows[1] && <p className="text-[13px] text-white/75 mt-1">{over ? 'You finished 1st, ' : 'You’re in 1st, '}<b className="text-banana tabular-nums">{(r.total - rows[1].total).toFixed(1)} pts</b> ahead.</p>}
                  </div>
                ))}
              </div>
            </div>
          )}
          <div className="divide-y divide-white/[0.05]">
            {rows.map((r) => {
              const u = users[r.owner.toLowerCase()];
              const isMe = !!me && r.owner.toLowerCase() === me;
              const isOpen = open === r.cardId;
              return (
                <div key={r.cardId} className={isMe ? 'bg-banana/[0.06] rounded-lg' : ''}>
                <button type="button" onClick={() => setOpen((cur) => (cur === r.cardId ? null : r.cardId))} aria-expanded={isOpen} className="w-full text-left flex items-center gap-3 py-2.5 px-1 rounded-lg hover:bg-white/[0.04] transition-colors">
                  <span className={`w-7 shrink-0 text-center text-sm font-bold tabular-nums ${data.started && r.rank <= 3 ? 'text-banana' : 'text-white/35'}`}>{data.started ? r.rank : '–'}</span>
                  <AvatarWithBadge imageUrl={u?.imageUrl ?? null} alt={u?.displayName || 'player'} size={28} equippedBadge={u?.equippedBadge ?? null} ripeness={u?.ripeness ?? null} showBadge={false} useNextImage={false} />
                  <div className="min-w-0 flex-1">
                    <p className={`flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm font-medium ${isMe ? 'text-banana' : 'text-white'}`}><span className="break-words">{u?.displayName || bananaPlaceholderName(r.owner)}</span>{isMe && <span className="text-[10px] text-banana/60">(You)</span>}{leftPill(r.left)}</p>
                    <p className="text-white/40 text-[11px] break-words">{teamLine(r.leagueName, r.token ?? r.cardId)} · finished {ordinal(r.place)}</p>
                    {data.started && <p className="text-white/35 text-[11px] tabular-nums">{r.weeks.map((w, i) => ({ w, n: 15 + i })).filter((x) => x.n <= (data.week ?? 17) && (x.n !== data.week || data.weekStarted)).map((x) => `Wk ${x.n} ${x.w.toFixed(1)}`).join(' · ')}</p>}
                  </div>
                  <span className="shrink-0 text-sm font-semibold tabular-nums text-white">{r.total.toFixed(1)}</span>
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
