/** The parts of a JMAP session (RFC 8620 section 2) that name its own account. */
export interface NamedSession {
  username?: unknown;
  primaryAccounts?: Record<string, string> | null;
  accounts?: Record<string, unknown> | null;
}

const MAIL = 'urn:ietf:params:jmap:mail';
const ADDRESS = /^[^\s@]+@[^\s@]+$/;

/**
 * The address the mail server reports for a session's own account,
 * lowercased: its `username`, or else the name of its primary mail account.
 * Empty when neither has a domain (a directory whose login names are no
 * addresses).
 *
 * Which domain an account belongs to, for the organisation's scoped rules,
 * comes from here and not from the name typed at sign-in: a server takes a
 * login without its domain, or under an alias, and reports the same account.
 */
export function reportedAddress(session: NamedSession | null | undefined): string {
  const primary = session?.primaryAccounts?.[MAIL];
  const account = typeof primary === 'string' ? session?.accounts?.[primary] as { name?: unknown } | undefined : undefined;
  for (const name of [session?.username, account?.name]) {
    const address = typeof name === 'string' ? name.trim().toLowerCase() : '';
    if (ADDRESS.test(address)) return address;
  }
  return '';
}
