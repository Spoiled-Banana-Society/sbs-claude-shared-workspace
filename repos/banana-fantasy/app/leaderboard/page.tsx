import { redirect } from 'next/navigation';

/** The old demo page (made-up names) lived here. This address now opens the real leaderboard. */
export default function LeaderboardRedirect() {
  redirect('/teams?view=leaderboard');
}
