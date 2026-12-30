'use client';

import { money, ordinal as place } from '@/lib/finals';
import React, { useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { isDraftingOpen, seasonUiLive } from '@/lib/draftTypes';
import type { League } from '@/types';
import type { MarketplaceTeam } from '@/lib/opensea';
import type { ModalTab } from './LeagueDetailModal';
import { useUnreadChatCount } from '@/hooks/useUnreadChatCount';
import { useNftOffers } from '@/hooks/useMarketplace';
import { buildTieredDraftPassUrl } from '@/lib/nftCard';

interface TeamCardProps {
  league: League;
  onOpenModal: (league: League, tab: ModalTab) => void;
  index?: number;
  /** Custom nickname the user set for this league. Falls back to
   *  league.name when missing/empty. */
  nickname?: string;
  /** Save handler — empty string clears the nickname. */
  onRename?: (leagueId: string, name: string) => Promise<void> | void;
  /** Authenticated wallet — used to scope the chat unread badge. */
  walletAddress?: string;
  /** This league's marketplace NFT (tokenId + listing), matched by leagueId. */
  marketplaceTeam?: MarketplaceTeam | null;
  /** Kept for prop compatibility — listing is handled in the marketplace, not here. */
  onListed?: (tokenId: string, orderHash: string, price: number) => void;
  onCancelled?: (tokenId: string) => void;
  /** True when this team was drafted in a Founder Draft → show the FOUNDER pill. */
  isFounder?: boolean;
  /** Weekly prize money still sitting on this card (2026-09-14). */
  winningsOnCard?: number;
  /** Move this card's winnings into the owner's Winnings balance. */
  onTransferWinnings?: (league: League) => void | Promise<void>;
  /** Playoff status (2026-12-15). undefined = playoffs not loaded/started → render exactly as before. */
  playoff?: { kind: 'finals' | 'pod' | 'out'; /** out: the pod it lost in */ lost?: { round: number; pod: number; rank: number | null }; /** out: finished 3rd or lower in its league, never in the playoffs */ missed?: boolean; pod?: number | null; round?: number; hofTrack?: boolean; podRank?: number | null; podScore?: number | null; podStarted?: boolean; podAdvancing?: boolean; podLeft?: number | null; /** Finals: live place among all finals teams and what it pays */ finals?: { rank: number; score: number; win: number; left: number | null; started: boolean; of: number }; official?: boolean; final?: boolean } | null;
  onOpenPod?: () => void;
}

const typeConfig = {
  jackpot: { label: 'Jackpot', pill: 'bg-jackpot', border: 'border-red-500/30', bg: 'bg-gradient-to-b from-red-500/[0.06] to-transparent', text: 'text-jackpot' },
  hof: { label: 'HOF', pill: 'bg-hof', border: 'border-[#D4AF37]/30', bg: 'bg-gradient-to-b from-[#D4AF37]/[0.06] to-transparent', text: 'text-hof' },
  pro: { label: 'Pro', pill: 'bg-pro', border: 'border-purple-500/25', bg: 'bg-white/[0.02]', text: 'text-pro' },
  regular: { label: 'Pro', pill: 'bg-pro', border: 'border-purple-500/25', bg: 'bg-white/[0.02]', text: 'text-pro' },
  jackhof: { label: 'JackHOF', pill: 'bg-gradient-to-r from-jackpot to-hof', border: 'border-red-500/30', bg: 'bg-gradient-to-b from-red-500/[0.05] via-[#D4AF37]/[0.05] to-transparent', text: 'text-hof' },
};

export function TeamCard({ league, onOpenModal, index = 0, nickname, onRename, walletAddress, marketplaceTeam, isFounder, winningsOnCard, onTransferWinnings, playoff, onOpenPod }: TeamCardProps) {
  const unreadCount = useUnreadChatCount(league.id, walletAddress);

  const mt = marketplaceTeam;
  const isListed = !!mt?.orderHash;

  const downloadCard = async () => {
    if (!mt?.imageUrl) return;
    try {
      const res = await fetch(mt.imageUrl);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `sbs-team-${mt.tokenId}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch { /* ignore download failure */ }
  };

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(nickname || '');
  useEffect(() => { setDraft(nickname || ''); }, [nickname]);
  const canEdit = typeof onRename === 'function';

  const teamLabel = mt?.tokenId ? `Team #${mt.tokenId}` : league.name;
  const displayName = nickname?.trim() || teamLabel;
  const leagueNo = mt?.leagueNumber ?? (league.name.match(/#\s*(\d+)/)?.[1] ?? null);

  const commit = () => { if (onRename) { void onRename(league.id, draft); } setEditing(false); };
  const cancel = () => { setDraft(nickname || ''); setEditing(false); };

  const config = typeConfig[league.type] || typeConfig.regular;
  const isCompleted = league.status === 'completed';

  const inSeason = seasonUiLive();
  const hasScores = league.leagueRank > 0 || league.seasonScore > 0 || league.weeklyScore > 0;

  const actionButtons: { tab: ModalTab; label: string; icon: React.ReactNode }[] = [
    // Season live: Standings first — the pod is what people check on a Sunday.
    ...(inSeason ? [{
      tab: 'standings' as ModalTab, label: 'Standings',
      icon: (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <line x1="8" y1="6" x2="21" y2="6" /><line x1="8" y1="12" x2="21" y2="12" /><line x1="8" y1="18" x2="21" y2="18" /><line x1="3" y1="6" x2="3.01" y2="6" /><line x1="3" y1="12" x2="3.01" y2="12" /><line x1="3" y1="18" x2="3.01" y2="18" />
        </svg>
      ),
    }] : []),
    {
      tab: 'roster', label: 'Roster',
      icon: (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      ),
    },
    {
      tab: 'board', label: 'Board',
      icon: (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" /><rect x="3" y="14" width="7" height="7" /><rect x="14" y="14" width="7" height="7" />
        </svg>
      ),
    },
    {
      tab: 'chat', label: 'Chat',
      icon: (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </svg>
      ),
    },
  ];

  return (
    <div
      className={`animate-card-enter rounded-2xl overflow-hidden border transition-all duration-200 ${isCompleted ? 'opacity-80' : ''} ${config.border} ${config.bg}`}
      style={{ animationDelay: `${index * 40}ms` }}
    >
      {/* Obsidian team card image — the hero. Tap → full-screen view. */}
      <div className={`relative aspect-[4/5] bg-[#0d0d12] ${playoff?.kind === 'out' ? '[&>img]:opacity-50' : ''}`}>
        {mt?.fillingWheelLevel ? (
          // Wheel-won JP/HOF pass still filling: gold HOF / red Jackpot pass art.
          <Image
            src={buildTieredDraftPassUrl(mt.tokenId, mt.fillingWheelLevel)}
            alt={`${mt.fillingWheelLevel === 'jackpot' ? 'Jackpot' : 'HOF'} Pass #${mt.tokenId}`}
            fill
            className="object-contain"
            sizes="(max-width: 640px) 100vw, 50vw"
            priority={index < 4}
            loading={index < 4 ? undefined : 'lazy'}
          />
        ) : mt?.imageUrl ? (
          <Image
            src={mt.imageUrl}
            alt={`Team #${mt.tokenId}`}
            fill
            className="object-contain"
            sizes="(max-width: 640px) 100vw, 50vw"
            // Preload the above-the-fold cards (first 2 rows of the 2-up grid)
            // so they paint immediately instead of lazy-loading on scroll.
            priority={index < 4}
            loading={index < 4 ? undefined : 'lazy'}
          />
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2">
            <span className={`text-[11px] font-bold uppercase tracking-widest ${config.text}`}>{config.label}</span>
            <span className="text-white/80 font-mono text-base">{mt?.tokenId ? `Team #${mt.tokenId}` : 'Team'}</span>
          </div>
        )}

        {/* Tier badge top-left (+ Listed indicator if on sale) */}
        <div className="absolute top-3 left-3 z-20 flex items-center gap-1.5 pointer-events-none">
          <span className={`text-[9px] font-bold uppercase tracking-wider text-white px-2.5 py-1 rounded-full ${config.pill}`}>{config.label}</span>
          {isFounder && (
            <span className="text-[9px] font-bold uppercase tracking-wider text-white px-2.5 py-1 rounded-full" style={{ background: '#06b6d4' }}>Founder</span>
          )}
          {playoff?.kind === 'finals' && (
            <span className="text-[9px] font-bold uppercase tracking-wider text-black bg-banana px-2.5 py-1 rounded-full">Finals</span>
          )}
          {playoff?.hofTrack && (
            <span className="text-[9px] font-bold uppercase tracking-wider text-hof bg-black/60 border border-hof/40 px-2 py-1 rounded-full">HOF Race</span>
          )}
          {playoff?.kind === 'out' && (
            <span className="text-[9px] font-bold uppercase tracking-wider text-white/70 bg-black/70 border border-white/15 px-2 py-1 rounded-full">{playoff.lost ? `Out in Round ${playoff.lost.round}` : playoff.missed ? 'Missed playoffs' : 'Eliminated'}</span>
          )}
          {isListed && (
            <span className="text-[9px] font-bold uppercase tracking-wider text-green-400 bg-green-500/15 border border-green-500/25 px-2 py-1 rounded-full">
              Listed{typeof mt?.price === 'number' ? ` $${mt.price.toFixed(2)}` : ''}
            </span>
          )}
        </div>
        {playoff?.kind === 'pod' && playoff.pod ? (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onOpenPod?.(); }}
            className="absolute bottom-3 left-3 z-20 flex items-center gap-1.5 text-[11px] font-bold text-black bg-banana hover:brightness-110 px-3 py-1.5 rounded-full shadow-lg shadow-black/40"
          >
            Playoff Pod #{playoff.pod}
            <span aria-hidden="true">›</span>
          </button>
        ) : playoff?.kind === 'finals' ? (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onOpenPod?.(); }}
            className="absolute bottom-3 left-3 z-20 flex items-center gap-1.5 text-[11px] font-bold text-black bg-banana hover:brightness-110 px-3 py-1.5 rounded-full shadow-lg shadow-black/40"
          >
            {playoff.finals?.started ? `${playoff.official ? 'Won' : 'Winning'} ${money(playoff.finals.win)}` : 'In the Finals'}
            <span aria-hidden="true">›</span>
          </button>
        ) : playoff?.lost || playoff?.missed ? (
          // How this team's season ended, one tap from the proof: the pod it lost in, or its final league table (FF Chris, 2026-12-30).
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); if (playoff.lost) onOpenPod?.(); else onOpenModal(league, 'standings'); }}
            className="absolute bottom-3 left-3 z-20 flex items-center gap-1.5 text-[11px] font-bold text-white bg-[#26262e] hover:bg-[#32323c] border border-white/20 px-3 py-1.5 rounded-full shadow-lg shadow-black/40"
          >
            {playoff.lost ? `${playoff.lost.rank ? `${ordinal(playoff.lost.rank)} in ` : ''}Pod #${playoff.lost.pod}` : `${ordinal(league.leagueRank)} in league · top 2 made it`}
            <span aria-hidden="true">›</span>
          </button>
        ) : null}

        {/* Direct download — no need to open the card first */}
        {mt?.imageUrl && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); void downloadCard(); }}
            className="absolute top-2.5 right-2.5 z-20 w-8 h-8 rounded-full text-white/70 hover:text-white hover:bg-black/40 flex items-center justify-center transition-colors"
            aria-label="Download card image"
            title="Download card"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" /></svg>
          </button>
        )}
      </div>

      {/* Info strip: Team # (left) · League # (right) */}
      <div className="px-4 pt-3.5 pb-1 flex items-center justify-between gap-2 min-w-0">
        {editing ? (
          <input
            autoFocus
            value={draft}
            maxLength={60}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') commit(); else if (e.key === 'Escape') cancel(); }}
            onBlur={commit}
            placeholder={teamLabel}
            className="bg-bg-elevated text-white text-base px-2 py-0.5 rounded border border-banana/40 outline-none focus:border-banana min-w-0 flex-1"
          />
        ) : (
          <h3 className="text-white font-mono font-bold text-base sm:text-[17px] truncate flex items-center gap-1.5 group/name min-w-0">
            <span className="truncate">{displayName}</span>
            {canEdit && (
              <button
                type="button"
                onClick={() => { setDraft(nickname || ''); setEditing(true); }}
                className="text-white/30 hover:text-banana opacity-0 group-hover/name:opacity-100 transition-opacity flex-shrink-0"
                aria-label="Rename team"
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                </svg>
              </button>
            )}
          </h3>
        )}
        {leagueNo != null && (
          <span className="text-white/40 text-xs font-mono flex-shrink-0">League #{leagueNo}</span>
        )}
      </div>

      {/* In-season numbers under the card art — the four columns last year's
          lobby table had: League Rank · Weekly Rank · Weekly Score · Season
          Score. Values come from the Go token doc the ESPN scorer stamps; the
          card art above is never touched. */}
      {inSeason && (
        <div className="mx-4 mt-2 grid grid-cols-4 gap-1 rounded-lg border border-white/[0.06] bg-white/[0.02] px-2 py-2">
          {/* Alive in a pod → this week's place in the pod (the league finish is frozen once the playoffs start). */}
          {playoff?.kind === 'pod' ? (
            <SeasonStat
              label="Pod"
              value={playoff.podStarted && playoff.podRank ? ordinal(playoff.podRank) : '—'}
              sub={playoff.podStarted && playoff.podRank ? 'of 10' : undefined}
              tone={playoff.podStarted && playoff.podAdvancing ? 'second' : 'plain'}
            />
          ) : playoff?.kind === 'finals' ? (
            <SeasonStat
              label="Finals"
              value={playoff.finals?.started ? place(playoff.finals.rank) : 'In'}
              sub={playoff.finals?.started ? `of ${playoff.finals.of}` : undefined}
              tone={playoff.finals?.started && playoff.finals.rank === 1 ? 'first' : 'second'}
            />
          ) : (
            <SeasonStat
              label="League"
              value={league.leagueRank > 0 ? ordinal(league.leagueRank) : '—'}
              sub={league.leagueRank > 0 ? 'of 10' : undefined}
              tone={league.leagueRank === 1 ? 'first' : league.leagueRank === 2 ? 'second' : 'plain'}
            />
          )}
          {playoff?.finals?.started ? (
            <SeasonStat label={playoff.official ? 'Won' : 'Winning'} value={money(playoff.finals.win)} tone="second" />
          ) : <SeasonStat
            label="Wk Rank"
            value={league.weeklyRank > 0 && playoff?.kind !== 'finals' ? `#${league.weeklyRank}` : '—'}
            sub={!playoff && league.weeklyRank > 0 && league.weeklyRank <= 5 ? 'top 5 · prize' : undefined}
            tone={!playoff && league.weeklyRank > 0 && league.weeklyRank <= 5 ? 'first' : 'plain'}
          />}
          {/* Pod teams: this round's score from the same snapshot as the pod place beside it, so the two can never disagree. */}
          <SeasonStat label="Wk Pts" value={playoff?.kind === 'pod' && playoff.podStarted && typeof playoff.podScore === 'number' ? playoff.podScore.toFixed(1) : playoff?.finals?.started ? playoff.finals.score.toFixed(1) : hasScores ? league.weeklyScore.toFixed(1) : '—'} />
          {/* Alive in a pod: the season total no longer counts — show players still to play this week instead. */}
          {playoff?.kind === 'pod' && playoff.final
            ? <SeasonStat label={playoff.round === 2 ? 'Finals' : 'Round 2'} value={playoff.podAdvancing ? 'In' : 'Out'} tone={playoff.podAdvancing ? 'second' : 'plain'} />
            : playoff?.finals && typeof playoff.finals.left === 'number'
            ? <SeasonStat label="Left" value={String(playoff.finals.left)} sub={playoff.finals.left === 1 ? 'player' : 'players'} tone={playoff.finals.left > 0 ? 'strong' : 'plain'} />
            : playoff?.kind === 'pod' && typeof playoff.podLeft === 'number'
            ? <SeasonStat label="Left" value={String(playoff.podLeft)} sub={playoff.podLeft === 1 ? 'player' : 'players'} tone={playoff.podLeft > 0 ? 'strong' : 'plain'} />
            : <SeasonStat label="Season" value={hasScores ? league.seasonScore.toFixed(1) : '—'} tone="strong" />}
        </div>
      )}

      {/* Weekly prize on this card (Boris 2026-09-14: money lives on the card until transferred) */}
      {winningsOnCard != null && winningsOnCard > 0 && (
        <div className="mx-4 mt-2 flex items-center justify-between gap-2 rounded-lg border border-banana/30 bg-banana/[0.08] px-3 py-2">
          <span className="text-sm font-bold text-banana tabular-nums">
            ${winningsOnCard.toFixed(2)} <span className="text-[10px] font-semibold text-banana/70 uppercase tracking-wide">won</span>
          </span>
          {onTransferWinnings && (
            <button onClick={() => { void onTransferWinnings(league); }} className="text-[11px] font-bold px-3 py-1.5 rounded-full bg-banana text-black hover:brightness-110 transition">
              Transfer to Winnings
            </button>
          )}
        </div>
      )}

      {/* Best offer — only for LISTED teams (fetching offers for every owned
          team floods the rate limiter), mirrors the marketplace Sell tab. */}
      {isListed && mt?.tokenId && <TeamOfferLine tokenId={mt.tokenId} />}

      {/* List for Sale — straight to the working list/delist form for this token.
          Shown only when it's actually listable: a wheel-won filling pass, an
          already-listed item, or a paid team. A free team mid-season can't list. */}
      {mt?.tokenId && (mt.fillingWheelLevel != null || isListed || !(mt.passType === 'free' && isDraftingOpen())) && (
        <div className="px-4 pt-2">
          <Link
            href={`/marketplace/${mt.tokenId}`}
            className={`flex items-center justify-center gap-1.5 w-full px-3 py-2 rounded-lg text-xs font-bold transition-colors ${isListed ? 'border border-green-500/30 text-green-400 bg-green-500/[0.06] hover:bg-green-500/15' : 'border border-banana/50 text-banana bg-banana/[0.06] hover:bg-banana hover:text-black'}`}
          >
            {isListed ? `Listed${typeof mt.price === 'number' ? ` $${mt.price.toFixed(2)}` : ''} · Manage` : 'List for Sale'}
          </Link>
        </div>
      )}

      {/* Actions */}
      <div className={`px-4 pb-4 pt-2 grid gap-1.5 ${actionButtons.length === 4 ? 'grid-cols-4' : 'grid-cols-3'}`}>
        {actionButtons.map(({ tab, label, icon }) => (
          <button
            key={tab}
            // Playoffs (Boris 2026-12-21): for a team in a pod, "Standings" means its PLAYOFF POD. It used to open the old
            // regular-season league, which reads like the pod (10 teams, "Week 15 · live") and had people thinking their pod place was wrong.
            // Same for a finals team (2026-12-29): its standings are the Finals board, not the old Week 14 league.
            onClick={() => (tab === 'standings' && (playoff?.kind === 'pod' || playoff?.kind === 'finals') && onOpenPod ? onOpenPod() : onOpenModal(league, tab))}
            className="relative min-w-0 flex items-center justify-center gap-1 px-1 py-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.10] border border-white/[0.07] text-white/55 hover:text-white/85 text-xs font-medium transition-colors"
          >
            {icon}
            {label}
            {tab === 'chat' && unreadCount > 0 && (
              <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#ff3b30] text-white text-[10px] font-bold flex items-center justify-center shadow-md" aria-label={`${unreadCount} unread messages`}>
                {unreadCount > 9 ? '9+' : unreadCount}
              </span>
            )}
          </button>
        ))}
      </div>

    </div>
  );
}

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
}

// One cell of the in-season strip. 1st = banana, 2nd = green (advancing),
// matching the Standings tab; "strong" = the season total.
function SeasonStat({ label, value, sub, tone = 'plain' }: { label: string; value: string; sub?: string; tone?: 'plain' | 'first' | 'second' | 'strong' }) {
  const color = tone === 'first' ? 'text-banana' : tone === 'second' ? 'text-green-400' : tone === 'strong' ? 'text-white' : 'text-white/80';
  return (
    <div className="min-w-0 text-center">
      <p className="text-[9px] uppercase tracking-wider text-white/30 font-semibold truncate">{label}</p>
      <p className={`font-mono font-bold text-sm leading-tight tabular-nums ${color}`}>
        {value}
        {sub && <span className="ml-0.5 text-[9px] font-normal text-white/30">{sub}</span>}
      </p>
    </div>
  );
}

// Best offer on a listed team, shown under the Team #/League # strip. Matches
// the marketplace Sell tab. Gated to listed teams by the caller so we don't
// fetch offers for every owned team (rate-limiter protection).
function TeamOfferLine({ tokenId }: { tokenId: string }) {
  const { bestOffer } = useNftOffers(tokenId);
  if (!bestOffer) return null;
  return (
    <div className="px-4 pt-1">
      <span className="text-[11px] text-text-muted font-mono">
        Best offer <span className="text-banana font-semibold">${bestOffer.amount.toFixed(2)}</span>
      </span>
    </div>
  );
}
