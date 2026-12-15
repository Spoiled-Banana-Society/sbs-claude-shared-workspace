'use client';

import React from 'react';
import { useSWRLike } from '@/hooks/useSWRLike';
import { fetchJson } from '@/lib/appApiClient';
import { useDraftRoomUsers } from '@/hooks/useDraftRoomUsers';
import { bananaPlaceholderName } from '@/utils/helpers';
import { AvatarWithBadge } from '@/components/badges/AvatarWithBadge';
import type { HofTrackRow } from '@/app/api/playoffs/hof/route';

interface HofData { live: boolean; started?: boolean; prizes?: number[]; gameweeks: string[]; rows: HofTrackRow[] }

/** Hall of Fame bonus track: HOF league winners, cumulative Weeks 15–17, top 3 paid. */
export function HofTrackModal({ walletAddress, onClose }: { walletAddress?: string | null; onClose: () => void }) {
  const q = useSWRLike<HofData | null>('playoffs-hof', ({ signal }) => fetchJson<HofData>('/api/playoffs/hof', { signal }), { enabled: true, fallbackData: null, revalidateOnFocus: true });
  const data = q.data;
  const users = useDraftRoomUsers((data?.rows ?? []).map((r) => r.owner));
  const me = (walletAddress || '').toLowerCase();
  const prizes = data?.prizes ?? [3000, 1200, 800];
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm" onClick={onClose} role="dialog" aria-modal="true" aria-label="Hall of Fame bonus track">
      <div className="w-full sm:max-w-xl max-h-[88vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl border border-hof/25 bg-[#0f0f15] p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 mb-1">
          <div>
            <h2 className="text-hof text-lg font-semibold tracking-tight">Hall of Fame Bonus Track</h2>
            <p className="text-white/45 text-xs mt-0.5">HOF league winners · Weeks 15–17 combined · 1st ${prizes[0]?.toLocaleString()} · 2nd ${prizes[1]?.toLocaleString()} · 3rd ${prizes[2]?.toLocaleString()}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="w-8 h-8 shrink-0 rounded-full bg-white/[0.06] text-white/60 hover:text-white hover:bg-white/10">✕</button>
        </div>
        <p className="text-white/35 text-[11px] mb-3">{data && !data.started ? 'Everyone starts at 0. Points add up across all three playoff weeks.' : 'Total = Week 15 + Week 16 + Week 17. These teams also play the regular playoffs.'}</p>
        {!data ? (
          <div className="space-y-2">{Array.from({ length: 10 }).map((_, i) => <div key={i} className="h-12 rounded-lg bg-white/[0.03] animate-pulse" />)}</div>
        ) : !data.live ? (
          <p className="text-white/40 text-sm py-8 text-center">The HOF bonus track hasn’t started yet.</p>
        ) : (
          <div className="divide-y divide-white/[0.05]">
            {data.rows.map((r) => {
              const u = users[r.owner.toLowerCase()];
              const mine = !!me && r.owner.toLowerCase() === me;
              const paid = data.started && r.rank <= 3;
              return (
                <div key={r.cardId} className={`flex items-center gap-3 py-2.5 px-1 rounded-lg ${mine ? 'bg-banana/[0.06]' : ''}`}>
                  <span className={`w-7 text-center text-sm font-bold tabular-nums ${paid ? 'text-hof' : 'text-white/35'}`}>{data.started ? r.rank : '–'}</span>
                  <AvatarWithBadge imageUrl={u?.imageUrl ?? null} alt={u?.displayName || 'player'} size={28} equippedBadge={u?.equippedBadge ?? null} ripeness={u?.ripeness ?? null} showBadge={false} useNextImage={false} />
                  <div className="min-w-0 flex-1">
                    <p className={`text-sm font-medium break-words ${mine ? 'text-banana' : 'text-white'}`}>{u?.displayName || bananaPlaceholderName(r.owner)}{mine && <span className="ml-1.5 text-[10px] text-banana/60">(You)</span>}{paid && <span className="ml-1.5 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-hof/15 text-hof">${prizes[r.rank - 1]?.toLocaleString()}</span>}</p>
                    <p className="text-white/40 text-[11px] break-words">Team #{r.token ?? r.cardId} · {r.leagueName}{data.started ? ` · ${r.weeks.map((w, i) => `W${15 + i} ${w.toFixed(1)}`).join(' · ')}` : ''}</p>
                  </div>
                  <span className={`text-sm font-semibold tabular-nums ${paid ? 'text-hof' : 'text-white'}`}>{r.total.toFixed(2)}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
