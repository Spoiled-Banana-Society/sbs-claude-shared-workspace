/**
 * A team's playoff spot belongs to whoever holds its card on-chain (Boris 2026-12-15: "whoever owns the team should
 * see the team"). The playoff field was built from a snapshot, so when a card is sold its entry has to be moved to the
 * buyer — first seen 2026-12-18 (Team #3761, sold mid-Round 1, still listed under the seller).
 *
 * The owner written here always comes from a FRESH on-chain read, never from the caller, so this is safe to trigger
 * from the (unauthenticated) marketplace activity log.
 */
import { FieldValue } from 'firebase-admin/firestore';
import type { Firestore, DocumentReference } from 'firebase-admin/firestore';
import { resolveOnchainOwners } from '@/lib/cardWinnings';
import { logger } from '@/lib/logger';

const REAL_TOKEN = /^\d{1,11}$/;

/** Find the playoff entry for an on-chain token: the entry keyed by the token, tagged with it, or the seat card linked to it. */
async function entryForToken(db: Firestore, tokenId: string): Promise<DocumentReference | null> {
  const direct = db.collection('playoff_entries').doc(tokenId);
  if ((await direct.get()).exists) return direct;
  const tagged = await db.collection('playoff_entries').where('token', '==', tokenId).limit(1).get();
  if (!tagged.empty) return tagged.docs[0].ref;
  for (const v of [tokenId, Number(tokenId)]) {
    const seats = await db.collection('draftTokens').where('RealTokenId', '==', v).limit(3).get();
    for (const s of seats.docs) { const ref = db.collection('playoff_entries').doc(s.id); if ((await ref.get()).exists) return ref; }
  }
  return null;
}

/** Move a token's playoff entry to its current on-chain holder if it differs. Returns what changed, or null. */
export async function syncPlayoffOwnerForToken(db: Firestore, tokenId: string): Promise<{ cardId: string; from: string; to: string } | null> {
  const tok = String(tokenId ?? '').trim();
  if (!REAL_TOKEN.test(tok)) return null;
  const owner = (await resolveOnchainOwners([tok], { fresh: true })).get(tok);
  if (!owner) return null;
  const ref = await entryForToken(db, tok);
  if (!ref) return null;
  return applyPlayoffOwner(ref, tok, owner, 'sale');
}

/**
 * Viewer-driven catch-up (Boris 2026-12-18: an OpenSea purchase must not wait until the nightly sweep): given the tokens a
 * wallet's own page says it holds, find playoff entries for those tokens listed under someone else, confirm on-chain that
 * this wallet really holds them, and move them. Costs a few small lookups only for tokens not already in the wallet's
 * playoff list. Returns the ids of entries that were moved to this wallet.
 */
export async function claimPlayoffEntriesForHolder(db: Firestore, wallet: string, heldTokens: string[], alreadyMine: Set<string>): Promise<string[]> {
  const w = wallet.toLowerCase();
  const missing = Array.from(new Set(heldTokens.filter((t) => REAL_TOKEN.test(t) && !alreadyMine.has(t)))).slice(0, 500);
  if (!missing.length) return [];
  const found: Array<{ ref: DocumentReference; token: string }> = [];
  for (let i = 0; i < missing.length; i += 30) {
    const q = await db.collection('playoff_entries').where('token', 'in', missing.slice(i, i + 30)).get();
    for (const d of q.docs) { const x = d.data() as { owner?: string; token?: string; alive?: boolean }; if (x.alive !== false && String(x.owner ?? '').toLowerCase() !== w) found.push({ ref: d.ref, token: String(x.token) }); }
  }
  if (!found.length) return [];
  const owners = await resolveOnchainOwners(found.map((f) => f.token), { fresh: true });
  const moved: string[] = [];
  for (const f of found) if (owners.get(f.token) === w) { const r = await applyPlayoffOwner(f.ref, f.token, w, 'holder opened My Teams'); if (r) moved.push(r.cardId); }
  return moved;
}

/** Write the new owner onto one entry (no-op when it already matches). Shared with the nightly sweep. */
export async function applyPlayoffOwner(ref: DocumentReference, tokenId: string, owner: string, why: string): Promise<{ cardId: string; from: string; to: string } | null> {
  const cur = (await ref.get()).data() as { owner?: string } | undefined;
  const from = String(cur?.owner ?? '').toLowerCase(); const to = owner.toLowerCase();
  if (!cur || !to || from === to) return null;
  await ref.update({ owner: to, token: tokenId, ownerCorrectedFrom: from, ownerCorrectedAt: new Date().toISOString(), ownerCorrectedWhy: `on-chain holder changed (${why})` });
  // Same fact for the leaderboard / league views, which read the holder overlay (otherwise they wait for the nightly sweep).
  try { await ref.firestore.collection('token_holders').doc(tokenId).set({ holder: to, source: `playoff-owner-sync (${why})`, updatedAt: FieldValue.serverTimestamp() }, { merge: true }); } catch { /* nightly sweep covers it */ }
  logger.info('playoff_entries.owner_moved', { cardId: ref.id, tokenId, from, to, why });
  return { cardId: ref.id, from, to };
}
