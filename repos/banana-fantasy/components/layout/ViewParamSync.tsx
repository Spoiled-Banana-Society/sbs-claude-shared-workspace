'use client';

import React from 'react';
import { useSearchParams } from 'next/navigation';

/**
 * Reports the URL's ?view= value to a parent. The leaderboard lives at /teams?view=leaderboard, so the nav needs the
 * query (not just the path) to light up the right tab. Mount inside <Suspense fallback={null}> — useSearchParams
 * would otherwise opt the whole page out of static rendering.
 */
export function ViewParamSync({ onView }: { onView: (v: string | null) => void }) {
  const v = useSearchParams()?.get('view') ?? null;
  React.useEffect(() => { onView(v); }, [v, onView]);
  return null;
}
