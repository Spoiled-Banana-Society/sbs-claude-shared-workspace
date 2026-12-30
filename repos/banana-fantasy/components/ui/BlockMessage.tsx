import Link from 'next/link';

const EMAIL = 'team@sbsfantasy.com';
const LINK = 'font-medium text-banana underline underline-offset-2';

/** Why someone can't withdraw: the support email is tappable, and the rule itself is one tap away in the Terms. */
export function BlockMessage({ message, username, className }: { message: string; username?: string | null; className?: string }) {
  const mail = `mailto:${EMAIL}?subject=${encodeURIComponent(`Withdrawal help: ${username || 'my account'}`)}`;
  return (
    <>
      <p className={className}>
        {message.split(EMAIL).map((part, i) => <span key={i}>{i > 0 && <a href={mail} className={LINK}>{EMAIL}</a>}{part}</span>)}
      </p>
      <p className={className}><Link href="/terms#eligibility" className={LINK}>See this in our Terms</Link></p>
    </>
  );
}
