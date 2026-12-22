'use client';

import React from 'react';
import { usePlayoffPod } from '@/hooks/usePlayoffs';
import { useScoreVersion } from '@/hooks/useScoreVersion';
import { useDraftRoomUsers } from '@/hooks/useDraftRoomUsers';
import { bananaPlaceholderName } from '@/utils/helpers';
import { AvatarWithBadge } from '@/components/badges/AvatarWithBadge';
import { countsAbove, isLateWeek, leftOf, podOutlook, podVerdict, type PodMathRow } from '@/lib/podMath';

const ROUND_LABEL: Record<number, string> = { 1: 'Week 15 · Playoff Round 1', 2: 'Week 16 · Playoff Round 2' };

/** A playoff pod: 10 teams, this week's score only, top 2 advance. Opened from a team card on My Teams. */
export function PlayoffPodModal({ round, pod, highlightCardId, walletAddress, onClose }: { round: number; pod: number; highlightCardId?: string | null; walletAddress?: string | null; onClose: () => void }) {
  const { data, loading } = usePlayoffPod(round, pod); const sv = useScoreVersion(); const past = !!data?.past; const final = past || (sv.final && !!data?.started && data.gameweek === sv.gameweek); const wild = past ? data?.wild ?? [] : sv.wild;
  const users = useDraftRoomUsers((data?.rows ?? []).map((r) => r.owner));
  const me = (walletAddress || '').toLowerCase();
  const [open, setOpen] = React.useState<string | null>(null);
  // "What has to happen" (Boris 2026-12-21): only once every team is down to its last few players — before that there
  // are too many combinations to say anything useful. Pure math on the rows already loaded (lib/podMath).
  const rows = (data?.rows ?? []) as unknown as PodMathRow[];
  const lateWeek = !past && isLateWeek(rows, !!data?.started);
  const nameOf = (cardId: string) => { const r = data?.rows.find((x) => x.cardId === cardId); const u = r ? users[r.owner.toLowerCase()] : null; return u?.displayName || (r ? bananaPlaceholderName(r.owner) : ''); };
  const leftLabel = (r: PodMathRow) => leftOf(r).map((l) => { const t = countsAbove(r, l.player); return t > 0.05 ? `${l.player} (counts above ${t.toFixed(1)})` : l.player; }).join(', ');
  const ord = (n: number) => `${n}${n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'}`;
  const myRows = rows.filter((r) => { const o = data?.rows.find((x) => x.cardId === r.cardId); return !!me && !!o && o.owner.toLowerCase() === me; });
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm" onClick={onClose} role="dialog" aria-modal="true" aria-label={`Playoff Pod ${pod}`}>
      <div className="w-full sm:max-w-lg max-h-[88vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl border border-white/10 bg-[#0f0f15] p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 mb-1">
          <div>
            <h2 className="text-white text-lg font-semibold tracking-tight">Playoff Pod #{pod}</h2>
            <p className="text-white/45 text-xs mt-0.5">{ROUND_LABEL[round] ?? `Round ${round}`} · {final ? 'Final' : `top ${data?.advance ?? 2} advance`}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="w-8 h-8 shrink-0 rounded-full bg-white/[0.06] text-white/60 hover:text-white hover:bg-white/10">✕</button>
        </div>
        <p className="text-white/35 text-[11px] mb-3">{data && !data.started ? 'Everyone starts this round at 0. Scores update as games are played.' : final ? 'This round is over. Green = advanced.' : 'This week’s points only. Green = advancing right now.'} Tap a team to see its lineup.</p>
        {loading ? (
          <div className="space-y-2">{Array.from({ length: 10 }).map((_, i) => <div key={i} className="h-12 rounded-lg bg-white/[0.03] animate-pulse" />)}</div>
        ) : !data ? (
          <p className="text-white/40 text-sm py-8 text-center">Couldn’t load this pod. Close and try again.</p>
        ) : (
          <>
          {/* Two or more of your teams in this pod: ONE compact box, a line per team (the same short verdicts as My Pods),
              so the standings stay near the top instead of sitting under a stack of boxes (AceJohn, Pod 3, 2026-12-21). */}
          {lateWeek && myRows.length > 1 && (
            <div className="mb-3 rounded-xl border border-banana/25 bg-banana/[0.05] px-3.5 py-3">
              <p className="text-[11px] font-bold uppercase tracking-wider text-banana/80">What has to happen</p>
              <div className="mt-1.5 divide-y divide-white/[0.06]">
                {myRows.map((r) => {
                  const v = podVerdict(r, rows, data.advance ?? 2); const league = data.rows.find((x) => x.cardId === r.cardId)?.leagueName ?? '';
                  return (
                    <div key={r.cardId} className="py-1.5">
                      <p className="text-[13px] font-semibold text-white">{league} <span className="text-white/45 font-normal">· {ord(r.rank)} · {r.score.toFixed(2)}</span></p>
                      <p className={`text-[12px] font-medium break-words ${v.status === 'clinched' ? 'text-green-400' : v.status === 'out' ? 'text-white/40' : 'text-white/85'}`}>{v.line}</p>
                    </div>
                  );
                })}
              </div>
              <p className="mt-1.5 text-[10px] leading-snug text-white/35">Each line assumes nothing else changes. Tap a team below for its lineup.</p>
            </div>
          )}
          {lateWeek && myRows.length === 1 && myRows.map((mineRow) => {
            const adv = data.advance ?? 2; const o = podOutlook(mineRow, rows, adv); const mineLeft = leftOf(mineRow);
            // Only threats that could really happen: one player needing 40+ is not worth a line.
            const threats = o.threats.filter((t) => (t.need ? t.need.score <= 40 : t.back <= 30)).sort((a, b) => a.back - b.back);
            const longShots = o.threats.length - threats.length;
            const targets = o.targets.filter((t) => (t.need ? t.need.score <= 40 : t.back <= 30)).sort((a, b) => a.back - b.back);
            const league = data.rows.find((x) => x.cardId === mineRow.cardId)?.leagueName ?? '';
            return (
              <div key={mineRow.cardId} className="mb-3 rounded-xl border border-banana/25 bg-banana/[0.05] px-3.5 py-3">
                <p className="text-[11px] font-bold uppercase tracking-wider text-banana/80">What has to happen</p>
                <p className="mt-0.5 text-sm font-semibold text-white">{league} · {ord(mineRow.rank)} · {mineRow.score.toFixed(2)}</p>
                {mineLeft.length > 0
                  ? <p className="mt-1 text-[12px] text-white/65">You have left: <span className="text-white/90">{leftLabel(mineRow)}</span></p>
                  : <p className="mt-1 text-[12px] text-white/65">You have no players left. Your score is final.</p>}
                {o.status === 'clinched' ? (
                  <p className="mt-2 text-[13px] font-semibold text-green-400">Clinched. At most {adv - 1 === 1 ? 'one team' : `${adv - 1} teams`} can still finish ahead of you, so you advance.</p>
                ) : o.status === 'out' ? (
                  <p className="mt-2 text-[13px] text-white/60">Out of reach. {adv} teams ahead of you can&apos;t be caught with what you have left.</p>
                ) : mineRow.rank <= adv ? (
                  <>
                    <p className="mt-2 text-[12px] font-semibold text-white/80">{threats.length ? 'Who can still pass you' : 'Nobody realistic can pass you from here.'}</p>
                    {threats.map((t) => (
                      <p key={t.row.cardId} className="mt-1 text-[12px] leading-snug text-white/75">
                        <span className="text-white font-medium">{nameOf(t.row.cardId)}</span> <span className="text-white/45">({ord(t.row.rank)}, {t.back.toFixed(2)} back)</span>{' '}
                        {t.need ? <>passes you if <span className="text-banana font-medium">{t.need.player}</span> scores <span className="text-banana font-medium tabular-nums">{t.need.score.toFixed(1)}+</span></> : <>has <span className="text-banana font-medium">{t.left.join(', ')}</span> left</>}
                      </p>
                    ))}
                    {longShots > 0 && <p className="mt-1 text-[11px] text-white/40">{longShots} other team{longShots === 1 ? '' : 's'} would need a 40+ point night from one player.</p>}
                  </>
                ) : (
                  <>
                    <p className="mt-2 text-[12px] font-semibold text-white/80">{targets.length ? `You need to pass ${mineRow.rank - adv} team${mineRow.rank - adv === 1 ? '' : 's'}. Who you can still catch` : 'You would need a 40+ point night from one player.'}</p>
                    {targets.map((t) => (
                      <p key={t.row.cardId} className="mt-1 text-[12px] leading-snug text-white/75">
                        <span className="text-white font-medium">{nameOf(t.row.cardId)}</span> <span className="text-white/45">({ord(t.row.rank)}, {t.back.toFixed(2)} ahead)</span>{' '}
                        {t.need ? <>you pass if your <span className="text-banana font-medium">{t.need.player}</span> scores <span className="text-banana font-medium tabular-nums">{t.need.score.toFixed(1)}+</span></> : <>you need a combination from your players left</>}
                      </p>
                    ))}
                  </>
                )}
                {o.status === 'open' && <p className="mt-2 text-[10px] leading-snug text-white/35">Each line assumes nothing else changes. Only 8 players count each week (QB, 2 RB, 2 WR, TE, DST, flex), so a player only adds what he scores above the teammate he replaces.</p>}
              </div>
            );
          })}
          <div className="divide-y divide-white/[0.05]">
            {data.rows.map((r) => {
              const u = users[r.owner.toLowerCase()];
              const mine = !!me && r.owner.toLowerCase() === me;
              const hl = highlightCardId && (r.cardId === highlightCardId || r.token === highlightCardId);
              return (
                <div key={r.cardId}>
                {/* The cut: everything above this line advances (shown once the pod has scores). */}
                {data.started && r.rank === (data.advance ?? 2) + 1 && (
                  <div className="flex items-center gap-2 py-1.5" aria-hidden="true">
                    <span className="h-px flex-1 bg-green-400/40" />
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-green-400/80">Top {data.advance ?? 2} {final ? 'advanced' : 'advance'}</span>
                    <span className="h-px flex-1 bg-green-400/40" />
                  </div>
                )}
                <button type="button" onClick={() => setOpen((cur) => (cur === r.cardId ? null : r.cardId))} aria-expanded={open === r.cardId} className={`w-full text-left flex items-center gap-3 py-2.5 px-1 rounded-lg hover:bg-white/[0.04] transition-colors ${hl ? 'bg-banana/[0.07]' : ''}`}>
                  <span className={`w-6 text-center text-sm font-bold tabular-nums ${r.advancing ? 'text-green-400' : 'text-white/35'}`}>{data.started ? r.rank : '–'}</span>
                  <AvatarWithBadge imageUrl={u?.imageUrl ?? null} alt={u?.displayName || 'player'} size={28} equippedBadge={u?.equippedBadge ?? null} ripeness={u?.ripeness ?? null} showBadge={false} useNextImage={false} />
                  <div className="min-w-0 flex-1">
                    <p className={`text-sm font-medium break-words ${mine ? 'text-banana' : 'text-white'}`}>{u?.displayName || bananaPlaceholderName(r.owner)}{mine && <span className="ml-1.5 text-[10px] text-banana/60">(You)</span>}</p>
                    <p className="text-white/40 text-[11px] break-words">Team #{r.token ?? r.cardId} · {r.leagueName}{r.via === 'wildcard' ? ' · Wildcard' : ''}</p>
                    {final && !r.advancing && wild.includes(r.cardId) && <p className="text-[11px] font-semibold text-green-400">Advanced · Wildcard</p>}
                    {/* Late in the week: WHO is left, and the score he must beat before he adds anything. */}
                    {lateWeek && typeof r.left === 'number' && r.left > 0 && r.left <= 4 && <p className="text-[11px] text-white/60 break-words">Left: <span className="text-white/85">{leftLabel(r as unknown as PodMathRow)}</span></p>}
                  </div>
                  {typeof r.left === 'number' && r.left > 0 && <span className="shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-white/10 text-gray-300 tabular-nums whitespace-nowrap">{r.left} left</span>}
                  <span className="shrink-0 text-right">
                    <span className={`block text-sm font-semibold tabular-nums ${r.advancing ? 'text-green-400' : 'text-white'}`}>{r.score.toFixed(2)}</span>
                    {/* Points behind the last advancing spot. */}
                    {data.started && r.rank > (data.advance ?? 2) && (
                      <span className="block text-[10px] text-white/40 tabular-nums whitespace-nowrap">{Math.max(0, (data.rows[(data.advance ?? 2) - 1]?.score ?? 0) - r.score).toFixed(1)} back</span>
                    )}
                  </span>
                  <span className={`text-white/30 text-xs shrink-0 transition-transform ${open === r.cardId ? 'rotate-90' : ''}`} aria-hidden="true">›</span>
                </button>
                {open === r.cardId && (
                  <div className="mx-1 mb-2 rounded-lg bg-white/[0.03] border border-white/[0.05] px-3 py-2">
                    {(r.lineup ?? []).some((p) => typeof p.teams === 'number') && (
                      <p className="text-[10px] text-white/40 mb-1"><span className="text-banana font-medium">Yellow</span> = only this team has him · ×3 = shared by 3 teams in this pod</p>
                    )}
                    {(r.lineup ?? []).length === 0 ? <p className="text-white/40 text-xs">Lineup not available.</p> : ['QB', 'RB', 'WR', 'TE', 'DST'].map((pos) => {
                      const ps = (r.lineup ?? []).filter((p) => p.pos === pos);
                      if (!ps.length) return null;
                      return (
                        <div key={pos} className="flex gap-3 py-1">
                          <span className="w-8 shrink-0 text-[10px] font-bold uppercase tracking-wider text-white/35 pt-0.5">{pos}</span>
                          <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-x-4">
                            {ps.map((p, k) => (
                              <div key={`${p.player}-${k}`} className="flex items-center justify-between gap-2 text-xs">
                                <span className={p.teams === 1 ? 'text-banana font-medium' : 'text-white/75'}>{p.player}{typeof p.teams === 'number' && p.teams > 1 && <span className="ml-1 text-[10px] text-white/35">×{p.teams}</span>}</span>
                                {p.toPlay && p.score === 0
                                  ? <span className="text-[10px] text-white/40 whitespace-nowrap">to play</span>
                                  : <span className={`tabular-nums ${p.score > 0 ? 'text-white/80' : 'text-white/30'}`}>{p.score.toFixed(2)}</span>}
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })}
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
