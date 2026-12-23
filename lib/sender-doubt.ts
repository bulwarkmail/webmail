import { getSenderVerification, isImportedMessage } from './email-headers';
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
