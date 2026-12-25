import { envelopeAlignment, getSenderVerification, isImportedMessage } from './email-headers';
import { toAsciiEmail } from './idn';
import type { Email } from './jmap/types';

type CheckedEmail = Pick<Email, 'from' | 'authenticationResults'> & Partial<Pick<Email, 'keywords'>>;

/**
 * Whether the receiving server's checks don't back the message's From
 * address: the case in which the reader warns about the sender. The address is
 * not one to put on a list of trusted ones then. False where there is nothing to
 * judge by: a server that writes no results, or a message from an imported file,
 * which no server of the user's checked.
 */
export function senderInDoubt(email: CheckedEmail): boolean {
  if (isImportedMessage(email)) return false;
  return getSenderVerification(email.authenticationResults, email.from?.[0]?.email) !== null;
}

/**
 * Whether a check speaks against the From address, so that the trust the user
 * gave it doesn't count for this message. More than the missing proof
 * senderInDoubt goes by: small senders often have no SPF or DKIM of their own,
 * or go through a service that signs with its name.
 *
 * - Failed: DMARC, SPF (`fail`) without any DKIM pass, and with nothing passing
 *   at all a DKIM signature or SPF (`softfail`).
 * - Also failed: nothing passes, and the From domain's DMARC policy is to refuse
 *   or quarantine such mail. Stalwart before 1.0 writes `dmarc=none` then, with
 *   the policy next to it (`policy.dmarc=reject`); from 1.0 on it is a `fail`.
 *   `policy.dmarc=none` says nothing, it stands there without any record too.
 * - Also failed: nothing passes, and the envelope names another domain than From,
 *   or none.
 * - Not failed: a pass for another domain while DMARC has nothing against it, and
 *   SPF and DKIM without a result (`none`, `neutral`, an error) for a From domain
 *   without such a policy.
 */
export function senderCheckFailed(email: CheckedEmail): boolean {
  if (isImportedMessage(email)) return false;
  const auth = email.authenticationResults;
  const from = email.from?.[0]?.email;
  const verification = getSenderVerification(auth, from);
  if (!auth || !verification) return false;
  if (verification.status === 'failed') return true;
  const dkim = auth.dkim?.all ?? (auth.dkim ? [auth.dkim] : []);
  const envelope = envelopeAlignment(auth, from);
  if (envelope.result === 'pass' || dkim.some((entry) => entry.result === 'pass')) return false;
  if (/^(?:quarantine|reject)$/i.test(auth.dmarc?.policy ?? '')) return true;
  return envelope.result === 'softfail' || dkim.some((entry) => entry.result === 'fail') || !envelope.aligned;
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
