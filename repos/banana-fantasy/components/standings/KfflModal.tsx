'use client';

import React from 'react';
import { usePrivy } from '@privy-io/react-auth';
import { useSWRLike } from '@/hooks/useSWRLike';
import { fetchJson } from '@/lib/appApiClient';
import { useDraftRoomUsers } from '@/hooks/useDraftRoomUsers';
import { bananaPlaceholderName } from '@/utils/helpers';
import { AvatarWithBadge } from '@/components/badges/AvatarWithBadge';
import type { KfflRow } from '@/app/api/playoffs/kffl/route';

interface KfflData { name: string; started: boolean; gameweeks: string[]; rows: KfflRow[] }
const ordinal = (n: number) => (n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`);

/** KFFL private playoff board: top 3 of each KFFL league, Weeks 15–17 combined, no eliminations. Members only. */
export function KfflModal({ walletAddress, onClose }: { walletAddress?: string | null; onClose: () => void }) {
  const privy = usePrivy();
  const q = useSWRLike<KfflData | null>('playoffs-kffl', async ({ signal }) => {
    const token = await privy.getAccessToken();
    return fetchJson<KfflData>('/api/playoffs/kffl', { signal, headers: token ? { Authorization: `Bearer ${token}` } : undefined });
  }, { enabled: true, fallbackData: null, revalidateOnFocus: true });
  const data = q.data;
  const users = useDraftRoomUsers((data?.rows ?? []).map((r) => r.owner));
  const me = (walletAddress || '').toLowerCase();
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
          <div className="divide-y divide-white/[0.05]">
            {data.rows.map((r) => {
              const u = users[r.owner.toLowerCase()];
              const mine = !!me && r.owner.toLowerCase() === me;
              return (
                <div key={r.cardId} className={`flex items-center gap-3 py-2.5 px-1 rounded-lg ${mine ? 'bg-banana/[0.06]' : ''}`}>
                  <span className={`w-7 text-center text-sm font-bold tabular-nums ${data.started && r.rank <= 3 ? 'text-banana' : 'text-white/35'}`}>{data.started ? r.rank : '–'}</span>
                  <AvatarWithBadge imageUrl={u?.imageUrl ?? null} alt={u?.displayName || 'player'} size={28} equippedBadge={u?.equippedBadge ?? null} ripeness={u?.ripeness ?? null} showBadge={false} useNextImage={false} />
                  <div className="min-w-0 flex-1">
                    <p className={`text-sm font-medium break-words ${mine ? 'text-banana' : 'text-white'}`}>{u?.displayName || bananaPlaceholderName(r.owner)}{mine && <span className="ml-1.5 text-[10px] text-banana/60">(You)</span>}</p>
                    <p className="text-white/40 text-[11px] break-words">Team #{r.token ?? r.cardId} · {r.leagueName} · finished {ordinal(r.place)}{data.started ? ` · ${r.weeks.map((w, i) => `W${15 + i} ${w.toFixed(1)}`).join(' · ')}` : ''}</p>
                  </div>
                  <span className="text-sm font-semibold tabular-nums text-white">{r.total.toFixed(2)}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
