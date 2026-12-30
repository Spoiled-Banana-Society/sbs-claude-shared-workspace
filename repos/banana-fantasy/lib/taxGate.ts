import { getWithdrawalsByUser, type PersonaVerificationData } from '@/lib/db-firestore';
import { W9_THRESHOLD, totalForYear } from '@/lib/taxForm';

/** True when this withdrawal takes the player to $2,000 or more this calendar year and we have no W-9 yet. */
export async function needsW9(userId: string, amount: number, v: PersonaVerificationData): Promise<boolean> {
  if (v.w9) return false;
  // Lifetime total is never below the year's, so nearly everyone stops here with no extra lookup.
  if ((v.cumulativeWithdrawals || 0) + amount < W9_THRESHOLD) return false;
  const rows = await getWithdrawalsByUser(userId);
  return totalForYear(rows, new Date().getFullYear()) + amount >= W9_THRESHOLD;
}
export const W9_REQUIRED = { requiresVerification: 'w9', message: 'A W-9 is needed once you reach $2,000 in a year' } as const;
