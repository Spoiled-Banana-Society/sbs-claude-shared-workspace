export const dynamic = 'force-dynamic';

import { rateLimit, RATE_LIMITS } from '@/lib/rateLimit';
import { ApiError } from '@/lib/api/errors';
import { json, jsonError, parseBody } from '@/lib/api/routeUtils';
import { getPrivyUser } from '@/lib/auth';
import { getAdminFirestore } from '@/lib/firebaseAdmin';
import { getPersonaVerification } from '@/lib/db-firestore';
import { W9_KEY_ID } from '@/lib/taxForm';

async function verifiedCaller(req: Request) {
  const { walletAddress } = await getPrivyUser(req);
  if (!walletAddress) throw new ApiError(403, 'Please log in again');
  const wallet = walletAddress.toLowerCase();
  const verification = await getPersonaVerification(wallet);
  if (!verification.tier1.verified) throw new ApiError(403, 'Identity verification comes first');
  return { wallet, verification };
}

/** What the player already gave us at the ID check, so they only type their number and sign. Own wallet only. */
export async function GET(req: Request) {
  const limited = rateLimit(req, RATE_LIMITS.prizes);
  if (limited) return limited;
  try {
    const { verification: v } = await verifiedCaller(req);
    const id = v.verifiedIdentity;
    const a = id?.address;
    return json({
      done: !!v.w9,
      name: [id?.firstName, id?.lastName].filter(Boolean).join(' '),
      street: a?.street ?? '', city: a?.city ?? '', state: a?.state ?? '', zip: a?.zip ?? '', country: a?.country ?? '',
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    if (err instanceof ApiError) return jsonError(err.message, err.status);
    return jsonError('Could not load the form', 500);
  }
}

/** Stores the sealed form. The server cannot open it and must never be sent the plain values. */
export async function POST(req: Request) {
  const limited = rateLimit(req, RATE_LIMITS.prizes);
  if (limited) return limited;
  try {
    const { wallet } = await verifiedCaller(req);
    const body = await parseBody(req);
    const field = (k: string, max: number) => {
      const x = body[k];
      if (typeof x !== 'string' || !x || x.length > max || !/^[A-Za-z0-9+/]+=*$/.test(x)) throw new ApiError(400, 'Form not readable, please try again');
      return x;
    };
    if (body.keyId !== W9_KEY_ID) throw new ApiError(400, 'Please refresh the page and try again');
    const sealed = { keyId: W9_KEY_ID, key: field('key', 1000), iv: field('iv', 40), data: field('data', 8000) };
    const signedAt = new Date().toISOString();
    const db = getAdminFirestore();
    const ref = db.collection('taxForms').doc(`${wallet}_${Date.now()}`);
    const batch = db.batch();
    batch.set(ref, { form: 'W-9', wallet, signedAt, backupWithholding: body.backupWithholding === true, sealed });
    batch.set(db.collection('personaVerifications').doc(wallet), { w9: { signedAt, formId: ref.id } }, { merge: true });
    await batch.commit();
    return json({ ok: true });
  } catch (err) {
    if (err instanceof ApiError) return jsonError(err.message, err.status);
    return jsonError('Could not save the form, please try again', 500);
  }
}
