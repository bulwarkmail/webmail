import { sanitizeDisplayName, splitMailbox } from '@/lib/rfc5322-mailbox';
import { foldCase } from '@/lib/lower-case-same-length';

/** One compose-autocomplete suggestion: a person, or a contact group. */
export type RecipientSuggestion = { name: string; email: string; group?: { id: string; memberCount: number } };

/** How many suggestions the compose autocomplete offers. */
export const MAX_SUGGESTIONS = 10;

/**
 * How well `query` matches any of `texts`: 0 at the start of a
 * word ("an" in "Anna" or "an@x"), 1 inside a word ("an" in "Daniel"),
 * -1 not at all. Word starts come first in the suggestions.
 */
export function matchRank(query: string, ...texts: (string | undefined)[]): number {
  const wanted = foldCase(query);
  let rank = -1;
  for (const text of texts) {
    if (!text) continue;
    const lower = foldCase(text);
    for (let at = lower.indexOf(wanted); at !== -1; at = lower.indexOf(wanted, at + 1)) {
      if (at === 0 || !/[\p{L}\p{N}]/u.test(lower[at - 1])) return 0;
      rank = 1;
    }
  }
  return rank;
}

/**
 * Reduces every suggestion to a clean display name plus a bare address and
 * collapses the ones that resolve to the same address.
 *
 * Contacts whose stored name is really a whole mailbox ("Jane <j@x.com>", the
 * usual result of a flattened vCard import) otherwise show up next to the
 * properly parsed card as a second, raw-looking suggestion, and picking that
 * one composes a malformed recipient the receiving server rejects (#672).
 * Groups carry no address and pass through untouched.
 */
export function normalizeSuggestions(results: RecipientSuggestion[]): RecipientSuggestion[] {
  const out: RecipientSuggestion[] = [];
  const indexByEmail = new Map<string, number>();
  for (const r of results) {
    if (r.group) {
      out.push(r);
      continue;
    }
    const mailbox = splitMailbox(r.email);
    if (!mailbox.email) continue;
    // The name loses any address it carries; when that leaves nothing, the one
    // the address field itself carried ("Jane <j@x.com>" stored as the address)
    // stands in.
    const name = sanitizeDisplayName(r.name) || mailbox.name || '';
    const suggestion = { name: name === mailbox.email ? '' : name, email: mailbox.email };
    const key = mailbox.email.toLowerCase();
    const seenAt = indexByEmail.get(key);
    if (seenAt === undefined) {
      indexByEmail.set(key, out.length);
      out.push(suggestion);
    } else if (!out[seenAt].name && suggestion.name) {
      // Keep the first hit's position but take a display name it was missing.
      out[seenAt].name = suggestion.name;
    }
  }
  return out;
}
