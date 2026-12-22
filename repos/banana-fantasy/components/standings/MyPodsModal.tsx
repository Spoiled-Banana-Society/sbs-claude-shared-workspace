'use client';

import React, { useMemo, useState } from 'react';
import { useMyPods, type MyPod, type MyPodTeam } from '@/hooks/usePlayoffs';
import { nextUp, useScoreVersion } from '@/hooks/useScoreVersion';

const ROUND_LABEL: Record<number, string> = { 1: 'Week 15 · Playoff Round 1', 2: 'Week 16 · Playoff Round 2' };
type Row = { pod: MyPod; team: MyPodTeam; gap: number };

/** All the viewer's playoff pods in one list: where each team stands and how far it is from the cut line. */
export function MyPodsModal({ walletAddress, onClose, onOpenPod }: { walletAddress?: string | null; onClose: () => void; onOpenPod: (v: { round: number; pod: number; cardId?: string }) => void }) {
  const { pods, loading } = useMyPods(walletAddress, true);
  const [sort, setSort] = useState<'cut' | 'pod'>('cut'); const sv = useScoreVersion(); const wild = (id: string) => sv.wild.includes(id);
  const rows = useMemo(() => {
    const out: Row[] = [];
    for (const p of pods ?? []) for (const t of p.teams) {
      // In a top spot: cushion over the first team out. Otherwise: points behind the last advancing spot.
      const gap = t.rank <= p.advance ? t.score - p.third : t.score - p.second;
      out.push({ pod: p, team: t, gap: Math.round(gap * 100) / 100 });
    }
    const byPod = (a: Row, b: Row) => a.pod.round - b.pod.round || a.pod.pod - b.pod.pod || a.team.rank - b.team.rank;
    out.sort(sort === 'pod' ? byPod : (a, b) => Math.abs(a.gap) - Math.abs(b.gap) || byPod(a, b));
    return out;
  }, [pods, sort]);
  const started = (pods ?? []).some((p) => p.started);
  const advancing = rows.filter((r) => r.team.advancing || wild(r.team.cardId)).length;
  const round = pods?.[0]?.round ?? 1;
  const tab = (id: 'cut' | 'pod', label: string) => (
    <button type="button" onClick={() => setSort(id)} className={`text-xs px-3 py-1.5 rounded-md transition-colors ${sort === id ? 'bg-white/10 text-white font-semibold' : 'text-white/45 hover:text-white/70'}`}>{label}</button>
  );
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm" onClick={onClose} role="dialog" aria-modal="true" aria-label="My Pods">
      <div className="w-full sm:max-w-lg max-h-[88vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl border border-white/10 bg-[#0f0f15] p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 mb-1">
          <div>
            <h2 className="text-white text-lg font-semibold tracking-tight">My Pods</h2>
            <p className="text-white/45 text-xs mt-0.5">{ROUND_LABEL[round] ?? `Round ${round}`} · {sv.final ? `Final · ${nextUp(14 + round)}` : 'top 2 in each pod advance'}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="w-8 h-8 shrink-0 rounded-full bg-white/[0.06] text-white/60 hover:text-white hover:bg-white/10">✕</button>
        </div>
        {loading ? (
          <div className="space-y-2 mt-3">{Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-12 rounded-lg bg-white/[0.03] animate-pulse" />)}</div>
        ) : !pods ? (
          <p className="text-white/40 text-sm py-8 text-center">Couldn’t load your pods. Close and try again.</p>
        ) : !rows.length ? (
          <p className="text-white/40 text-sm py-8 text-center">You have no teams in a pod this round.</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 mt-2 mb-2">
              <p className="text-white/55 text-xs">{rows.length} {rows.length === 1 ? 'team' : 'teams'} in {pods.length} {pods.length === 1 ? 'pod' : 'pods'}{started && <> · <span className="text-green-400 font-semibold">{sv.final ? `${advancing} advanced` : `${advancing} advancing right now`}</span></>}</p>
              <div className="flex items-center gap-1 rounded-lg bg-white/[0.04] p-0.5">{tab('cut', 'Closest to the cut')}{tab('pod', 'Pod #')}</div>
            </div>
            {!started && <p className="text-white/35 text-[11px] mb-2">Everyone starts this round at 0. Scores update as games are played.</p>}
            {rows.some((r) => r.team.verdict) && <p className="text-white/35 text-[11px] mb-2">Each line shows what has to happen, if nothing else changes. Tap a pod for the full picture.</p>}
            <div className="divide-y divide-white/[0.05]">
              {rows.map(({ pod: p, team: t, gap }) => (
                <button key={t.cardId} type="button" onClick={() => onOpenPod({ round: p.round, pod: p.pod, cardId: t.cardId })} className="w-full flex items-center gap-3 py-2.5 px-1 text-left rounded-lg hover:bg-white/[0.04] transition-colors">
                  <span className={`w-9 shrink-0 text-center text-sm font-bold tabular-nums ${t.advancing ? 'text-green-400' : 'text-white/35'}`}>{p.started ? ordinal(t.rank) : '–'}</span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-banana">Pod #{p.pod}</p>
                    <p className="text-white/45 text-[11px] break-words">Team #{t.teamNumber} · {t.leagueName}</p>
                    {sv.final && p.started && (t.advancing || wild(t.cardId) ? <p className="mt-0.5 text-[12px] font-semibold text-green-400">{t.advancing ? 'Advanced' : 'Advanced · Wildcard'}</p> : <p className="mt-0.5 text-[12px] font-medium text-white/35">Out</p>)}
                    {/* Late in the week: what has to happen for this team, in one line (same math as the pod view). */}
                    {!sv.final && t.verdict && <p className={`mt-0.5 text-[12px] font-medium break-words ${t.verdict.status === 'clinched' ? 'text-green-400' : t.verdict.status === 'out' ? 'text-white/35' : 'text-white/85'}`}>{t.verdict.line}</p>}
                  </div>
                  {typeof t.left === 'number' && t.left > 0 && <span className="shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-white/10 text-gray-300 tabular-nums whitespace-nowrap">{t.left} left</span>}
                  <div className="text-right shrink-0">
                    <p className={`text-sm font-semibold tabular-nums ${t.advancing ? 'text-green-400' : 'text-white'}`}>{t.score.toFixed(2)}</p>
                    {p.started && <p className={`text-[11px] tabular-nums ${t.rank <= p.advance ? 'text-green-400/70' : 'text-white/40'}`}>{t.rank <= p.advance ? `+${gap.toFixed(1)} over 3rd` : `${Math.abs(gap).toFixed(1)} behind 2nd`}</p>}
                  </div>
                  <span className="text-white/30 text-sm shrink-0" aria-hidden="true">›</span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function ordinal(n: number): string { const s = ['th', 'st', 'nd', 'rd']; const v = n % 100; return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`; }
