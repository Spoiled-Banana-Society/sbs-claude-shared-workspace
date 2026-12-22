'use client';

import type { PlayoffStatus } from '@/hooks/usePlayoffStatus';

/** One plain line on a team for sale: is it still in the playoffs, and where. Renders nothing while unknown. */
export function PlayoffStatusTag({ status, className = '' }: { status: PlayoffStatus | null; className?: string }) {
  if (!status) return null;
  const color = status.alive ? 'text-green-400' : status.hof ? 'text-hof' : 'text-text-muted';
  const dot = status.alive ? 'bg-green-400' : status.hof ? 'bg-hof' : 'bg-white/25';
  return (
    <p className={`flex items-start gap-1.5 text-[11px] font-semibold leading-snug ${color} ${className}`}>
      <span className={`mt-[0.4em] h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} aria-hidden="true" />
      <span className="break-words">{status.label}</span>
    </p>
  );
}
