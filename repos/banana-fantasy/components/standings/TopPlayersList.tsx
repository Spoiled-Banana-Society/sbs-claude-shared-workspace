'use client';

import React, { useMemo, useRef } from 'react';
import { useSWRLike } from '@/hooks/useSWRLike';
import { fetchJson } from '@/lib/appApiClient';
import { useScoreVersion, useRefetchOnScoreVersion } from '@/hooks/useScoreVersion';
import { useDraftRoomUsers } from '@/hooks/useDraftRoomUsers';
import { bananaPlaceholderName } from '@/utils/helpers';
import { AvatarWithBadge } from '@/components/badges/AvatarWithBadge';
import type { TopPlayersData } from '@/app/api/playoffs/players/route';

export interface MyPodCount { round: number; top: number; teams: number }
const COLS = 'grid grid-cols-[34px_1fr_84px] sm:grid-cols-[50px_1fr_110px] gap-2';

/** Leaderboard → Playoffs → Players: who has the most teams in a spot to advance. */
export function TopPlayersList({ gameweek, current, me, mine }: { gameweek: string; /** the round being played now */ current: boolean; me: string; mine?: MyPodCount | null }) {
  const sv = useScoreVersion(); const sent = useRef('');
  const want = current && sv.on && sv.v ? sv.v : '';
  const q = useSWRLike<TopPlayersData | null>(
    sv.ready ? `playoffs-players:${gameweek}` : null,
    ({ signal }) => { sent.current = want; return fetchJson<TopPlayersData | null>('/api/playoffs/players', { signal, query: { gameweek, ...(want ? { v: want } : {}) } }); },
    { enabled: sv.ready, fallbackData: null, revalidateOnFocus: true },
  );
  useRefetchOnScoreVersion({ ...sv, on: sv.on && current }, q.mutate, sent);
  const data = q.data;
  const users = useDraftRoomUsers(useMemo(() => (data?.rows ?? []).map((r) => r.owner), [data]));
  if (!data) {
    return !sv.ready || q.isValidating
      ? <div className="space-y-2">{Array.from({ length: 10 }).map((_, i) => <div key={i} className="h-14 rounded-lg bg-white/[0.03] animate-pulse" />)}</div>
      : <p className="py-10 text-center text-sm text-white/45">Couldn’t load the players list. Refresh to try again.</p>;
  }
  const { round, started, final, previous } = data;
  const next = round === 1 ? 'Round 2' : 'the Finals';
  const line = !started ? 'Ranked by teams still alive until the first game starts.'
    : final ? `Most teams moving on to ${next}.`
    : 'Most teams in the top 2 right now. Updates with the scores.';
  // Not in the top 25: show the viewer their own place under the list (worked out here; the list itself is the same for everyone).
  const listed = !!me && data.rows.some((r) => r.owner === me);
  const val = (top: number, teams: number) => (started ? top : teams);
  const own = !listed && me && mine && mine.round === round && mine.teams > 0
    ? { rank: 1 + data.counts.filter(([t, n]) => val(t, n) > val(mine.top, mine.teams)).length, top: mine.top, teams: mine.teams } : null;
  const row = (key: string, rank: number, who: React.ReactNode, top: number, teams: number, first: number | null, hl: boolean) => (
    <div key={key} className={`${COLS} px-4 py-3 items-center ${hl ? 'bg-banana/[0.08]' : ''}`}>
      <span className="text-white/50 text-sm tabular-nums">{rank}</span>
      <div className="min-w-0">{who}{started && !!first && <p className="mt-0.5 pl-[34px] text-[11px] text-white/45">{first} in 1st place</p>}</div>
      <div className="text-right">
        <p className={`text-base font-bold tabular-nums ${started ? 'text-green-400' : 'text-white'}`}>{val(top, teams)}</p>
        {started && <p className="text-[11px] text-white/45 tabular-nums whitespace-nowrap">of {teams} {teams === 1 ? 'team' : 'teams'}</p>}
      </div>
    </div>
  );
  return (
    <div>
      <div className="mb-3 px-1">
        <p className="text-sm font-semibold text-white">Top Players <span className="font-normal text-white/45">· Round {round}{final ? ' · Final' : ''}</span></p>
        <p className="mt-0.5 text-xs text-white/50">{previous ? 'Round 2 pods aren’t set yet, so this is Round 1. ' : ''}{line}</p>
      </div>
      <div className="rounded-xl border border-white/[0.06] overflow-hidden">
        <div className={`${COLS} px-4 py-3 bg-white/[0.03] border-b border-white/[0.06] text-[10px] uppercase tracking-wider font-medium text-white/30`}>
          <div>#</div><div>Player</div><div className="text-right text-white/70">{!started ? 'Teams' : final ? 'Advanced' : 'In top 2'}</div>
        </div>
        <div className="divide-y divide-white/[0.04]">
          {data.rows.map((r) => {
            const u = users[r.owner]; const isMe = r.owner === me; const name = u?.displayName || bananaPlaceholderName(r.owner);
            return row(r.owner, r.rank, (
              <div className="flex items-center gap-2">
                <AvatarWithBadge imageUrl={u?.imageUrl ?? null} alt={name} size={26} equippedBadge={u?.equippedBadge ?? null} ripeness={u?.ripeness ?? null} showBadge={false} useNextImage={false} />
                <span className={`min-w-0 text-sm font-medium break-words ${isMe ? 'text-banana' : 'text-white'}`}>{name}{isMe && <span className="ml-1.5 text-[10px] text-banana/60">(You)</span>}</span>
              </div>
            ), r.top, r.teams, r.first, isMe);
          })}
        </div>
        {own && <div className="border-t border-white/[0.12]">{row('me', own.rank, <span className="text-sm font-medium text-banana">You</span>, own.top, own.teams, null, true)}</div>}
      </div>
    </div>
  );
}
