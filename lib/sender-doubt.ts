import { getSenderVerification, isImportedMessage } from './email-headers';
import { toAsciiEmail } from './idn';
import type { Email } from './jmap/types';

/**
 * Whether the receiving server's checks don't back the message's From
 * address: the case in which the reader warns about the sender. Trust in an
 * address counts for nothing then. False where there is nothing to judge by:
 * a server that writes no results, or a message from an imported file, which
 * no server of the user's checked.
 */
export function senderInDoubt(email: Pick<Email, 'from' | 'authenticationResults'> & Partial<Pick<Email, 'keywords'>>): boolean {
  if (isImportedMessage(email)) return false;
  return getSenderVerification(email.authenticationResults, email.from?.[0]?.email) !== null;
}

/**
 * Whether the message was handed in on the user's own server by someone of
 * the organisation: it carries no results header, which the server writes on
 * all mail from outside, and its From domain is one of `domains` or below one
 * (lib/external-mail.ts internalDomains). The rule invitations and sender
 * logos go by.
 */
export function handedInByOwnOrganisation(
  email: Pick<Email, 'from' | 'authenticationResults' | 'authenticationResultsIgnored'> & Partial<Pick<Email, 'keywords'>>,
  domains: readonly string[],
): boolean {
  if (email.authenticationResults || email.authenticationResultsIgnored || isImportedMessage(email)) return false;
  const domain = toAsciiEmail(email.from?.[0]?.email ?? '').split('@').pop()?.toLowerCase();
  return !!domain && domains.some((own) => domain === own || domain.endsWith(`.${own}`));
}
