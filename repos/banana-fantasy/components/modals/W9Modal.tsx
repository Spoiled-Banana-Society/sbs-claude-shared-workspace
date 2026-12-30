'use client';

import { useEffect, useRef, useState } from 'react';
import { usePrivy } from '@privy-io/react-auth';
import { Modal } from '../ui/Modal';
import { US_STATES } from './VerificationModal';
import { W9_CERTIFICATION, formatTin, isPossibleTin, sealW9, signatureMatches, tinDigits } from '@/lib/taxForm';

const INPUT = 'w-full px-3.5 py-3 rounded-xl bg-bg-tertiary border border-bg-elevated text-text-primary text-base placeholder:text-text-muted focus:outline-none focus:border-banana/60 transition-colors';
const LABEL = 'text-sm font-medium text-text-secondary block mb-1.5';

/** W-9 for players who reach $2,000 in a year. Sealed on their device: see lib/taxForm. */
export function W9Modal({ onClose, onComplete }: { onClose: () => void; onComplete: () => void }) {
  const { getAccessToken } = usePrivy();
  const tokenRef = useRef(getAccessToken); tokenRef.current = getAccessToken;
  const [loading, setLoading] = useState(true);
  const [f, setF] = useState({ name: '', street: '', city: '', state: '', zip: '' });
  const [usPerson, setUsPerson] = useState<boolean | null>(null);
  const [tin, setTin] = useState('');
  const [tinFocus, setTinFocus] = useState(false);
  const [withheld, setWithheld] = useState(false);
  const [signature, setSignature] = useState('');
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let gone = false;
    (async () => {
      try {
        const token = await tokenRef.current();
        const r = await fetch('/api/tax/w9', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
        const d = r.ok ? await r.json() : null;
        if (gone || !d) return;
        const st = String(d.state ?? '').trim();
        const state = US_STATES.find((s) => s.code === st.toUpperCase() || s.name.toLowerCase() === st.toLowerCase())?.code ?? '';
        setF({ name: d.name ?? '', street: d.street ?? '', city: d.city ?? '', state, zip: d.zip ?? '' });
        if (d.country === 'US') setUsPerson(true);
      } catch { /* they can type it */ } finally { if (!gone) setLoading(false); }
    })();
    return () => { gone = true; };
  }, []);

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((p) => ({ ...p, [k]: e.target.value }));
  const tinOk = isPossibleTin(tin);
  const signed = signatureMatches(f.name, signature);
  const ready = usPerson === true && !!f.name.trim() && !!f.street.trim() && !!f.city.trim() && !!f.state && /^\d{5}(-?\d{4})?$/.test(f.zip.trim()) && tinOk && signed;

  const submit = async () => {
    if (!ready || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setError('');
    try {
      const sealed = await sealW9({
        form: 'W-9 (Rev. March 2024) substitute', classification: 'Individual/sole proprietor',
        name: f.name.trim(), street: f.street.trim(), city: f.city.trim(), state: f.state, zip: f.zip.trim(),
        tin: tinDigits(tin), backupWithholding: withheld, certification: W9_CERTIFICATION, signature: signature.trim(), signedAt: new Date().toISOString(),
      });
      const token = await tokenRef.current();
      const r = await fetch('/api/tax/w9', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ ...sealed, backupWithholding: withheld }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || 'Could not save the form, please try again');
      onComplete();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the form, please try again');
      setSending(false);
    } finally {
      inFlight.current = false;
    }
  };

  const choice = (v: boolean, text: string) => (
    <button type="button" aria-pressed={usPerson === v} onClick={() => setUsPerson(v)} className={`flex-1 rounded-xl border px-4 py-3 text-sm font-semibold transition ${usPerson === v ? 'border-banana bg-banana/10 text-banana' : 'border-bg-elevated bg-bg-tertiary text-text-secondary hover:text-text-primary'}`}>{text}</button>
  );

  return (
    <Modal isOpen onClose={() => { if (!sending) onClose(); }} title="One quick tax form" size="md" sheetOnMobile>
      {loading ? (
        <p className="py-12 text-center text-sm text-text-muted">Loading…</p>
      ) : (
        <div className="space-y-5">
          <p className="text-sm leading-relaxed text-text-secondary">Congrats! This withdrawal takes you to $2,000 or more this year, so US tax rules mean we need a W-9 from you. You only do this once, then you can withdraw.</p>

          <div>
            <p className={LABEL}>Are you a US citizen or US resident?</p>
            <div className="flex gap-3">{choice(true, 'Yes')}{choice(false, 'No')}</div>
          </div>

          {usPerson === false && (
            <p className="rounded-xl border border-bg-elevated bg-bg-tertiary/60 px-4 py-3 text-sm leading-relaxed text-text-secondary">No problem, you need a different form. Email <a href="mailto:team@sbsfantasy.com?subject=Tax%20form%20outside%20the%20US" className="text-banana underline">team@sbsfantasy.com</a> and we&apos;ll help you finish. Your winnings stay safe here.</p>
          )}

          {usPerson === true && (
            <>
              <div>
                <label htmlFor="w9-name" className={LABEL}>Full legal name</label>
                <input id="w9-name" value={f.name} onChange={set('name')} autoComplete="name" placeholder="As on your tax return" className={INPUT} />
              </div>
              <div>
                <label htmlFor="w9-street" className={LABEL}>Street address</label>
                <input id="w9-street" value={f.street} onChange={set('street')} autoComplete="street-address" className={INPUT} />
              </div>
              <div>
                <label htmlFor="w9-city" className={LABEL}>City</label>
                <input id="w9-city" value={f.city} onChange={set('city')} autoComplete="address-level2" className={INPUT} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="w9-state" className={LABEL}>State</label>
                  <select id="w9-state" value={f.state} onChange={set('state')} className={INPUT}>
                    <option value="">Select…</option>
                    {US_STATES.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="w9-zip" className={LABEL}>ZIP code</label>
                  <input id="w9-zip" value={f.zip} onChange={set('zip')} inputMode="numeric" autoComplete="postal-code" className={INPUT} />
                </div>
              </div>
              <div>
                <label htmlFor="w9-tin" className={LABEL}>Social Security number (or ITIN)</label>
                <input
                  id="w9-tin" value={formatTin(tin)} onChange={(e) => setTin(tinDigits(e.target.value))} onFocus={() => setTinFocus(true)} onBlur={() => setTinFocus(false)}
                  inputMode="numeric" autoComplete="off" spellCheck={false} data-1p-ignore placeholder="XXX-XX-XXXX"
                  style={!tinFocus && tin ? ({ WebkitTextSecurity: 'disc' } as React.CSSProperties) : undefined}
                  className={`${INPUT} tabular-nums tracking-wide`}
                />
                {tin && !tinFocus && !tinOk
                  ? <p className="mt-1.5 text-xs text-error">That number doesn&apos;t look right. Please check it.</p>
                  : <p className="mt-1.5 text-xs text-text-muted">Kept private and only used for taxes.</p>}
              </div>

              <div className="rounded-xl border border-bg-tertiary bg-bg-tertiary/50 p-4 text-xs leading-relaxed text-text-secondary">
                <p className="font-semibold text-text-primary">Form W-9: Under penalties of perjury, I certify that:</p>
                <ol className="mt-2 list-decimal space-y-1.5 pl-4">
                  {W9_CERTIFICATION.map((c, i) => <li key={i} className={i === 1 && withheld ? 'line-through opacity-60' : ''}>{c}</li>)}
                </ol>
                <label className="mt-3 flex cursor-pointer items-start gap-2.5 border-t border-white/[0.06] pt-3">
                  <input type="checkbox" checked={withheld} onChange={(e) => setWithheld(e.target.checked)} className="mt-0.5 h-4 w-4 accent-banana" />
                  <span>Only check this if the IRS told you that you&apos;re subject to backup withholding. It crosses out item 2. Most people leave it empty.</span>
                </label>
              </div>

              <div>
                <label htmlFor="w9-sign" className={LABEL}>Sign by typing your full name</label>
                <input id="w9-sign" value={signature} onChange={(e) => setSignature(e.target.value)} autoComplete="off" placeholder={f.name.trim() || 'Your full name'} className={`${INPUT} italic`} />
                {signature.trim() && !signed && <p className="mt-1.5 text-xs text-text-muted">Type it the same as your full legal name above.</p>}
              </div>

              {error && <p className="text-sm text-error">{error}</p>}
              <button type="button" onClick={() => { void submit(); }} disabled={!ready || sending} className={`w-full rounded-full px-6 py-3.5 text-sm font-semibold transition ${ready && !sending ? 'bg-banana text-black hover:brightness-110 active:scale-[0.98]' : 'cursor-not-allowed bg-bg-tertiary text-text-muted'}`}>
                {sending ? 'Sending…' : 'Sign and continue'}
              </button>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
