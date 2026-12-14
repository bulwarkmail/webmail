/**
 * The oldest Stalwart Bulwark works with is 1.0.3. Stalwart publishes no
 * version a client could read, but its session tells 0.16 apart: it marks
 * its accounts with urn:stalwart:jmap, and from 1.0 on it also lists
 * urn:ietf:params:jmap:principals:owner (RFC 9670) in every account, which
 * 0.16 never does. 1.0.0 to 1.0.2 look like 1.0.3 here.
 */

/** What connect() throws for a session of a Stalwart older than Bulwark supports. */
export const STALWART_TOO_OLD = 'STALWART_TOO_OLD';

type SessionAccounts = Record<string, { accountCapabilities?: Record<string, unknown> } | null | undefined>;

/** Whether `session` comes from Stalwart 0.16, told by its primary account. */
export function isUnsupportedStalwart(session: {
  accounts?: SessionAccounts;
  primaryAccounts?: Record<string, string>;
}): boolean {
  const accounts = session.accounts ?? {};
  const primary = session.primaryAccounts?.['urn:ietf:params:jmap:mail'] ?? Object.keys(accounts)[0];
  const capabilities = primary ? accounts[primary]?.accountCapabilities : undefined;
  if (!capabilities || !('urn:stalwart:jmap' in capabilities)) return false;
  return !('urn:ietf:params:jmap:principals:owner' in capabilities);
}
