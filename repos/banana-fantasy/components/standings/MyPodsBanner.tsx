'use client';

import React from 'react';

/**
 * The My Pods entry point during pod rounds (Boris 2026-12-19): a full-width banner, not a small chip — it's the main
 * thing to open in Round 1 / Round 2. `detail` is the one line under the title (round, alive count, how many are in a top 2).
 */
export function MyPodsBanner({ onClick, detail, title = 'My Pods' }: { onClick: () => void; detail?: string; /** 'The Finals' once there are no pods left */ title?: string }) {
  return (
    // Same column grid as the team cards below (Boris 2026-12-19): full width on a phone; on desktop the banner is exactly
    // one card wide, so its right edge lines up with the first card instead of stopping at an arbitrary point.
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 min-[1800px]:grid-cols-4 gap-4 sm:gap-5">
    <button
      type="button"
      onClick={onClick}
      className="w-full flex items-center justify-between gap-3 rounded-2xl border border-banana/35 bg-banana/[0.08] hover:bg-banana/[0.13] px-4 py-3.5 sm:px-6 sm:py-4 text-left transition-colors"
    >
      <span className="min-w-0">
        <span className="block text-lg sm:text-xl font-bold text-banana leading-tight">{title}</span>
        {detail && <span className="block mt-0.5 text-[12px] sm:text-sm text-white/65">{detail}</span>}
      </span>
      <svg className="shrink-0 text-banana" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
    </button>
    </div>
  );
}
