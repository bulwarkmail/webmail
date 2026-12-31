import { decodeSegment } from '@/lib/decode-segment';
import { parseHttpUrl } from '@/lib/http-url';
import { isSendableDomain, toAsciiEmail } from '@/lib/idn';

/**
 * Whether typed text has the shape of an address (something@domain.tld),
 * for taking it while the user types: looser than isValidEmail, so an
 * address with non-ASCII letters (IDN) is taken too.
 */
export function looksLikeEmailAddress(text: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text);
}

/**
 * RFC 5322 compliant email validation with security enhancements
 */
export function isValidEmail(email: string): boolean {
  // Length check
  if (!email || email.length > 254) return false;

  // Security: Block control characters and header injection
  if (/[\r\n\0<>]/.test(email)) return false;

  // RFC 5322 compliant regex (simplified but secure)
  const emailRegex = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

  if (!emailRegex.test(email)) return false;

  // Additional checks
  const [localPart] = email.split('@');

  // Local part max 64 chars
  if (localPart.length > 64) return false;

  return true;
}

/**
 * Whether mail can go to `address`, whose domain may be written in its own
 * script (`info@bücher.de`): it is sent in ASCII form, exactly as it reads.
 */
export function isValidRecipient(address: string): boolean {
  const ascii = toAsciiEmail(address);
  return isValidEmail(ascii) && isSendableDomain(ascii);
}

/** Typed text as the address of a guest, its domain in ASCII form; null when it has no address's shape (looksLikeEmailAddress) or no such domain. */
export function guestAddress(text: string): string | null {
  const ascii = toAsciiEmail(text.trim());
  return looksLikeEmailAddress(ascii) && isSendableDomain(ascii) ? ascii : null;
}

/**
 * Validate comma-separated email list
 * @returns Object with validation result and invalid emails
 */
export function validateEmailList(csv: string): {
  valid: boolean;
  invalidEmails: string[];
} {
  if (!csv?.trim()) {
    return { valid: true, invalidEmails: [] };
  }

  const emails = csv.split(',').map(e => e.trim()).filter(Boolean);
  const invalid = emails.filter(e => !isValidRecipient(e));

  return {
    valid: invalid.length === 0,
    invalidEmails: invalid
  };
}

/**
 * Validate unsubscribe URL (RFC 2369 List-Unsubscribe)
 * Only allows safe protocols: http, https, mailto
 * @param url - URL to validate
 * @returns true if URL is safe to use
 */
export function isValidUnsubscribeUrl(url: string): boolean {
  if (!url?.trim()) return false;

  if (url.startsWith('mailto:')) {
    const email = url.substring(7);
    const emailPart = email.split('?')[0];
    return isValidRecipient(decodeSegment(emailPart));
  }

  return parseHttpUrl(url) !== null;
}

/**
 * Parse List-Unsubscribe header and extract all valid URLs
 * RFC 2369 allows multiple comma-separated URLs in <url> format
 * @param header - Raw List-Unsubscribe header value
 * @returns Object with http and mailto URLs, plus preferred method
 */
export function parseUnsubscribeUrls(header: string): {
  http?: string;
  mailto?: string;
  preferred?: 'http' | 'mailto';
} {
  if (!header?.trim()) return {};

  const matches = header.match(/<[^<>]+>/g);
  if (!matches) return {};

  const urls = matches.map(m => m.slice(1, -1).trim());

  const http = urls.find(u =>
    (u.startsWith('http://') || u.startsWith('https://')) &&
    isValidUnsubscribeUrl(u)
  );
  const mailto = urls.find(u =>
    u.startsWith('mailto:') &&
    isValidUnsubscribeUrl(u)
  );

  const preferred = http ? 'http' : (mailto ? 'mailto' : undefined);

  return { http, mailto, preferred };
}

/**
 * Parse a mailto: URL into its parts so the client can send the message
 * itself. Query values are percent-decoded manually rather than via
 * URLSearchParams because RFC 6068 uses %-encoding only - a literal "+"
 * in a subject or address must stay a plus, not become a space.
 * @param url - mailto: URL, e.g. "mailto:a@b.c?subject=Unsubscribe%20123"
 * @returns Recipients plus optional subject/body, or null without a valid recipient
 */
export function parseMailtoUrl(url: string): { to: string[]; subject?: string; body?: string } | null {
  if (!url?.startsWith('mailto:')) return null;

  const rest = url.slice(7);
  const queryIndex = rest.indexOf('?');
  const addressPart = queryIndex === -1 ? rest : rest.slice(0, queryIndex);
  const query = queryIndex === -1 ? '' : rest.slice(queryIndex + 1);

  const to = addressPart
    .split(',')
    .map(a => decodeSegment(a).trim())
    .filter(isValidRecipient)
    .map(toAsciiEmail);

  let subject: string | undefined;
  let body: string | undefined;
  for (const pair of query.split('&')) {
    const eq = pair.indexOf('=');
    if (eq === -1) continue;
    const key = pair.slice(0, eq).toLowerCase();
    const value = decodeSegment(pair.slice(eq + 1));
    if (key === 'subject') subject = value;
    else if (key === 'body') body = value;
    else if (key === 'to' && isValidRecipient(value.trim())) to.push(toAsciiEmail(value.trim()));
  }

  return to.length > 0 ? { to, subject, body } : null;
}

const UNSUBSCRIBE_SUBJECT_MAX = 200;
const UNSUBSCRIBE_BODY_MAX = 500;

/**
 * Parse a List-Unsubscribe mailto: URL for a one-click send from the
 * user's own account. The sender of the newsletter wrote this URL, so it is
 * held to what an unsubscribe request needs: exactly one recipient, taken
 * from the address part (`to=` query fields are ignored, and a list of
 * addresses is refused), a single-line subject and a short body. The
 * confirmation shows all three before anything is sent.
 */
export function parseUnsubscribeMailto(url: string): { to: [string]; subject?: string; body?: string } | null {
  const parsed = parseMailtoUrl(url);
  if (!parsed) return null;

  const rest = url.slice(7);
  const queryIndex = rest.indexOf('?');
  const addressPart = queryIndex === -1 ? rest : rest.slice(0, queryIndex);
  const addresses = addressPart.split(',').filter((a) => a.trim() !== '');
  if (addresses.length !== 1) return null;
  let to: string;
  try {
    to = decodeURIComponent(addresses[0]).trim();
  } catch {
    to = addresses[0].trim();
  }
  if (!isValidRecipient(to)) return null;

  const subject = parsed.subject?.replace(/[\r\n]+/g, ' ').trim().slice(0, UNSUBSCRIBE_SUBJECT_MAX) || undefined;
  const body = parsed.body?.slice(0, UNSUBSCRIBE_BODY_MAX) || undefined;
  return { to: [toAsciiEmail(to)], subject, body };
}
