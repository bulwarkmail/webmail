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
export function draftSignatureAtEnd(headers: Record<string, string | string[]> | null | undefined): boolean | undefined {
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return undefined;
  const name = DRAFT_SIGNATURE_HEADER.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== name) continue;
    const first = (Array.isArray(value) ? value[0] : value)?.trim().toLowerCase();
    if (first === 'end') return true;
    if (first === 'none') return false;
  }
  return undefined;
}
