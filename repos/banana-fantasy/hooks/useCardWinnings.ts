'use client';

import { useCallback, useMemo, useRef } from 'react';
import { usePrivy } from '@privy-io/react-auth';
import { useSWRLike } from '@/hooks/useSWRLike';
import { useAuth } from '@/hooks/useAuth';
import { fetchJson } from '@/lib/appApiClient';
import type { CardWinnings } from '@/lib/cardWinnings';

interface CardsResponse { cards: CardWinnings[]; total: number }
export interface TransferResult { transferred: Array<{ tokenId: string; amount: number; leagueName: string }>; total: number; skipped: Array<{ tokenId: string; reason: string }> }

/** Weekly prize money sitting on the cards this wallet owns, plus the card → site-balance transfer. No polling. */
export function useCardWinnings(opts?: { userId?: string; heldTokens?: string[] }) {
  const { user } = useAuth();
  const privy = usePrivy();
  const ownerId = (opts?.userId ?? user?.walletAddress ?? '').toLowerCase();
  // Tokens the page knows this wallet holds on-chain (My Teams' live list): lets a just-bought card show its prize
  // money immediately. Sorted + capped so the cache key is stable.
  const held = useMemo(() => Array.from(new Set((opts?.heldTokens ?? []).filter((t) => /^\d{1,11}$/.test(t)))).sort().slice(0, 500).join(','), [opts?.heldTokens]);
  const heldRef = useRef(held); heldRef.current = held;
  const heldKey = held || '0';

  const query = useSWRLike<CardsResponse>(
    ownerId ? `cardwinnings:${ownerId}:${heldKey}` : null,
    async ({ signal }) => {
      const token = await privy.getAccessToken();
      return fetchJson<CardsResponse>('/api/prizes/cards', { signal, query: { userId: ownerId, ...(heldRef.current ? { tokens: heldRef.current } : {}) }, headers: token ? { Authorization: `Bearer ${token}` } : undefined });
    },
    { enabled: !!ownerId, fallbackData: { cards: [], total: 0 }, revalidateOnFocus: true },
  );

  const byToken = useMemo(() => new Map((query.data?.cards ?? []).map((c) => [c.tokenId, c])), [query.data]);
  // Prizes on seats that had no chain token when awarded are filed under the seat's own id; find those by draft.
  const byDraft = useMemo(() => new Map((query.data?.cards ?? []).filter((c) => !c.chainTokenId && c.draftId).map((c) => [c.draftId, c])), [query.data]);

  const transfer = useCallback(async (tokenIds?: string[]): Promise<TransferResult> => {
    const token = await privy.getAccessToken();
    const res = await fetchJson<TransferResult>('/api/prizes/transfer', {
      method: 'POST',
      body: JSON.stringify({ userId: ownerId, tokenIds }),
      headers: { 'content-type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
    await query.mutate();
    return res;
  }, [ownerId, privy, query]);

  return { cards: query.data?.cards ?? [], total: query.data?.total ?? 0, byToken, byDraft, isLoading: query.isLoading, refresh: query.mutate, transfer };
}
