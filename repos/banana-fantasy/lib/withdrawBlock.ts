import { checkBlockRules } from '@/lib/verifyBlockRules';
import { createNotification } from '@/lib/queueNotifications';
import { ADMIN_BELL_WALLET } from '@/lib/cardWinnings';
import type { PersonaVerificationData } from '@/lib/db-firestore';

export interface WithdrawBlock { title: string; message: string }
const PLACE: Record<string, string> = { HI: 'Hawaii', ID: 'Idaho', MT: 'Montana', NV: 'Nevada', WA: 'Washington', AZ: 'Arizona' };

/** Why this verified player can't withdraw, or null when they can. People verified before we kept addresses are never blocked for that. */
export function withdrawBlockFor(v: Pick<PersonaVerificationData, 'verifiedIdentity'>): WithdrawBlock | null {
  if (!v.verifiedIdentity?.address?.country) return null;
  const r = checkBlockRules(v.verifiedIdentity);
  if (!r.blocked || r.code === 'MISSING_VERIFICATION_DATA') return null;
  const keep = 'Your winnings stay on your account.';
  const help = 'Moved, or think this is a mistake? Email team@sbsfantasy.com.';
  if (r.code === 'STATE_DFS_BANNED' || r.code === 'STATE_BEST_BALL_BANNED') {
    const place = PLACE[r.detail ?? ''] ?? r.detail ?? 'your state';
    return { title: `You can't withdraw in ${place}`, message: `State rules there don't allow payouts for our contests. ${keep} ${help}` };
  }
  if (r.code === 'COUNTRY_NOT_SUPPORTED') return { title: "You can't withdraw from your country", message: `Withdrawals are only available in the US and Canada. ${keep} ${help}` };
  return { title: "You can't withdraw right now", message: `${r.message ?? ''} ${keep} ${help}`.trim() };
}

/** One bell to Boris per player, however many times they try. */
export async function tellAdminBlocked(wallet: string, v: Pick<PersonaVerificationData, 'verifiedIdentity'>, b: WithdrawBlock): Promise<void> {
  const name = [v.verifiedIdentity?.firstName, v.verifiedIdentity?.lastName].filter(Boolean).join(' ') || wallet;
  await createNotification(ADMIN_BELL_WALLET, {
    type: 'system', title: `Withdrawal blocked: ${name}`,
    message: `${b.title.replace("You can't withdraw", "Can't withdraw")}. Don't pay this one.`, link: '/admin', icon: '🚫', dedupeKey: `wd-blocked-${wallet}`,
  });
}
