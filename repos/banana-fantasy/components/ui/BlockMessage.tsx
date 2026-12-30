const EMAIL = 'team@sbsfantasy.com';
const LINK = 'font-medium text-banana underline underline-offset-2';

/** Why someone can't withdraw: the support email is tappable. No Terms link until the Terms name the states (Boris 2026-12-30). */
export function BlockMessage({ message, username, className }: { message: string; username?: string | null; className?: string }) {
  const mail = `mailto:${EMAIL}?subject=${encodeURIComponent(`Withdrawal help: ${username || 'my account'}`)}`;
  return (
    <p className={className}>
      {message.split(EMAIL).map((part, i) => <span key={i}>{i > 0 && <a href={mail} className={LINK}>{EMAIL}</a>}{part}</span>)}
    </p>
  );
}
