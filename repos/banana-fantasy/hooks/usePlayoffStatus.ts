'use client';

import { useCallback } from 'react';
import { useSWRLike } from '@/hooks/useSWRLike';
import { fetchJson } from '@/lib/appApiClient';
import type { AliveMap } from '@/app/api/playoffs/alive/route';

export interface PlayoffStatus { alive: boolean; hof: boolean; /** "Still alive · Round 2 · Pod #12" */ label: string; /** "Round 2" / "Finals" / "HOF race" / "Out" */ short: string }

/**
 * Playoff status of any drafted team by its token number. One small shared list per visit (no per-card requests);
 * null until it has loaded or when the playoffs aren't on, so a team is never called out by mistake.
 */
export function usePlayoffStatus(): (tokenId: string | number | null | undefined) => PlayoffStatus | null {
  const { data } = useSWRLike<AliveMap | null>('playoffs-alive', ({ signal }) => fetchJson<AliveMap>('/api/playoffs/alive', { signal }), { fallbackData: null });
  return useCallback((tokenId) => {
    if (!data?.on || tokenId == null || tokenId === '') return null;
    const t = data.teams[String(tokenId)];
    if (!t) return { alive: false, hof: false, label: 'Out of the playoffs', short: 'Out' };
    const [stage, pod, hof] = t; const race = hof ? ' · HOF race' : '';
    if (stage === 2) return { alive: true, hof: !!hof, label: `Still alive · In the finals${race}`, short: 'Finals' };
    if (stage === 1) return { alive: true, hof: !!hof, label: `Still alive · Round ${data.round || 1}${pod ? ` · Pod #${pod}` : ''}${race}`, short: `Round ${data.round || 1}` };
    return { alive: false, hof: true, label: 'Out of the pods · Still in the HOF race', short: 'HOF race' };
  }, [data]);
}
