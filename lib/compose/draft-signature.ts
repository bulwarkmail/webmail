import { firstHeaderValue, type HeaderRecord } from '@/lib/header-value';


/**
 * Whether a plain-text draft ends with the composer's own signature, kept in
 * `X-Bulwark-Signature` (`end` or `none`). Plain text has no markup to tell
 * the composer's signature from the same closing at the end of a forwarded or
 * quoted mail. A draft without the header (another client's, or one saved
 * before it) is judged by its text, as before.
 */
export const DRAFT_SIGNATURE_HEADER = 'X-Bulwark-Signature';

/** The header as a JMAP create property; nothing for a draft that isn't plain text. */
export function draftSignatureProperty(atEnd: boolean | undefined): Record<string, string> {
  if (atEnd === undefined) return {};
  return { [`header:${DRAFT_SIGNATURE_HEADER}:asText`]: atEnd ? 'end' : 'none' };
}

/** What a re-opened draft says: true for `end`, false for `none`, undefined when it says nothing. */
export function draftSignatureAtEnd(headers: HeaderRecord): boolean | undefined {
  const value = firstHeaderValue(headers, DRAFT_SIGNATURE_HEADER)?.trim().toLowerCase();
  if (value === 'end') return true;
  if (value === 'none') return false;
  return undefined;
}
