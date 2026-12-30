// W-9 collection (Boris 2026-12-30). Winners who reach $2,000 in a calendar year sign a W-9 once; no second ID check.
// The form is encrypted IN THE BROWSER with this public key. The private key is only on Boris's Mac, so neither this
// site, the database nor the host can ever read a Social Security number. Never send or log the plain values.
export const W9_THRESHOLD = 2000;
export const W9_KEY_ID = 'w9-2026-12';
export const W9_PUBLIC_KEY = 'MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAri8Ib/Q9bAvAuqfVOoofKAHvjrDJBOB3sFkZPXZdpqjBkPfsNCcf7TLjaKrzXiU/KqzmsAnCk2IWZs9tWM8zBVwV3+l36qcaKoJCFldVEaFNQKXfXYLIeNMqCC5Z21zG6o3O5UEJKZwGzHpVcyuDYa1ngfasSlBavifVPOBQoCxa66xFrG7FStpK+XGhHEZiTJ/0Kdd25Hio5cNztc/EZ6ifMFolm0BwNBuyWwjDFr2sRQE2QVgiyAiMRBoI+y0HJ40kA33bOkrT30tpGdaltIrn7cPoB5MDhmtSAQdbfcCRl9JAYSNyTSuiQzOs1H1IPIDCHxpMmaDbV+vgbrTow6mQRThQbTTYC1DPySj8n6L0QHS7BOq3igizI2RxnG9AmJYXF7Lx7Z/e4gPSTHr0AgcSUw2CT7AmSRA5FFVpMFCm8gU8C3iuI4hr6wwhPsyHVsmiaZX0/S+hQHRvgQwVnWMBA0/zF2K/P6p0j1Qnqr4niGnVEFHlqBLvJ+iRMqoRAgMBAAE=';

export interface W9Payload {
  form: 'W-9 (Rev. March 2024) substitute';
  name: string; classification: 'Individual/sole proprietor';
  street: string; city: string; state: string; zip: string;
  tin: string;
  backupWithholding: boolean;          // true = item 2 crossed out
  certification: string[]; signature: string; signedAt: string;
}
export interface SealedW9 { keyId: string; key: string; iv: string; data: string }

/** Part II of the official form, word for word. */
export const W9_CERTIFICATION = [
  'The number shown on this form is my correct taxpayer identification number (or I am waiting for a number to be issued to me); and',
  'I am not subject to backup withholding because (a) I am exempt from backup withholding, or (b) I have not been notified by the Internal Revenue Service (IRS) that I am subject to backup withholding as a result of a failure to report all interest or dividends, or (c) the IRS has notified me that I am no longer subject to backup withholding; and',
  'I am a U.S. citizen or other U.S. person; and',
  'The FATCA code(s) entered on this form (if any) indicating that I am exempt from FATCA reporting is correct.',
];

export const tinDigits = (v: string) => v.replace(/\D/g, '').slice(0, 9);
export const formatTin = (v: string) => { const d = tinDigits(v); return [d.slice(0, 3), d.slice(3, 5), d.slice(5)].filter(Boolean).join('-'); };
/** A possible SSN or ITIN: catches typos and made-up numbers, does not prove it is theirs. */
export function isPossibleTin(v: string): boolean {
  const d = tinDigits(v);
  if (d.length !== 9 || /^(\d)\1{8}$/.test(d) || d === '123456789' || d === '078051120') return false;
  const area = d.slice(0, 3), group = Number(d.slice(3, 5)), serial = d.slice(5);
  if (area === '000' || area === '666' || group === 0 || serial === '0000') return false;
  if (area[0] !== '9') return true;
  return (group >= 50 && group <= 65) || (group >= 70 && group <= 88) || (group >= 90 && group <= 92) || (group >= 94 && group <= 99);
}
const squash = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
export const signatureMatches = (name: string, signature: string) => !!squash(name) && squash(name) === squash(signature);

const b64 = (b: ArrayBuffer | Uint8Array) => { let s = ''; for (const x of new Uint8Array(b as ArrayBuffer)) s += String.fromCharCode(x); return btoa(s); };
export async function sealW9(p: W9Payload): Promise<SealedW9> {
  const pub = await crypto.subtle.importKey('spki', Uint8Array.from(atob(W9_PUBLIC_KEY), (c) => c.charCodeAt(0)), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const aes = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, new TextEncoder().encode(JSON.stringify(p)));
  const key = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, pub, await crypto.subtle.exportKey('raw', aes));
  return { keyId: W9_KEY_ID, key: b64(key), iv: b64(iv), data: b64(data) };
}

/** Money requested or paid that counts toward `year`. Paid counts in the year it was paid; anything open counts now. */
export function totalForYear(rows: Array<{ status?: string; amount?: number; updatedAt?: string; createdAt?: string }>, year: number): number {
  return rows.reduce((sum, r) => {
    if (r.status === 'denied' || r.status === 'failed') return sum;
    const settled = r.status === 'paid' || r.status === 'completed';
    const y = settled ? new Date(r.updatedAt ?? r.createdAt ?? '').getFullYear() : year;
    return y === year ? sum + Number(r.amount || 0) : sum;
  }, 0);
}
