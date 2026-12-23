import { displayText } from './bidi';
import { toAsciiEmail } from './idn';

/**
 * The name a mail gives its sender, as it is shown. Anyone can write
 * anything into it, an address or a line of blanks included; the reader goes
 * by the address behind it, so the name must not pass for one. Replying,
 * searching and exporting keep the name as sent.
 */

/** White space of every kind, and the letters that are drawn as a blank. */
const BLANKS = /[\s\u2800\u3164\uffa0]+/g;
const AT = /[@\uff20\ufe6b]/;
/** An address in brackets, as a mailbox is written; the last bracket may be missing. */
const BRACKETED = /[<([][^<>()[\]]*[@\uff20\ufe6b][^<>()[\]]*[>)\]]?/g;
const SEPARATORS = /([\s<>()[\]{}"'\u201c\u201d\u2018\u2019,;|]+)/;

/** Whether both are one address, whatever the letter case and the spelling of the domain. */
export const sameAddress = (a: string, b: string) => toAsciiEmail(a).toLowerCase() === toAsciiEmail(b).toLowerCase();

/** Whether a word is an address: something, an at sign, and a domain with a dot. */
function isAddress(word: string): boolean {
  const at = word.search(AT);
  return at > 0 && word.slice(at + 1).includes('.');
}

/**
 * `name` on one line, without what reorders or hides text, and without an
 * address that isn't the sender's: `Ann <ann@bank.example>` is shown as
 * "Ann", `'ann@corp.example' via Team` as "'ann' via Team". A name that is
 * nothing but another address gives way to the real one.
 */
export function shownSenderName(name: string | null | undefined, email: string | null | undefined): string {
  const text = displayText(name ?? '').replace(BLANKS, ' ').trim();
  if (!AT.test(text)) return text;
  const words = text
    .replace(BRACKETED, (group) => (group.split(SEPARATORS).some(isAddress) ? ' ' : group))
    .split(SEPARATORS);
  let ownWord = false;
  let foreign = false;
  const kept = words.map((word) => {
    if (!isAddress(word)) return word;
    if (email && sameAddress(word, email)) {
      ownWord = true;
      return word;
    }
    foreign = true;
    return word.slice(0, word.search(AT));
  });
  // Is there a word left that says who it is?
  const says = words.some((word) => /[\p{L}\p{N}]/u.test(word) && !isAddress(word));
  if (!says) return ownWord && !foreign ? kept.join('').replace(BLANKS, ' ').trim() : (email ?? '');
  return kept.join('').replace(BLANKS, ' ').trim();
}

/** A sender as shown: the same address, its name through shownSenderName. */
export function shownSender<T extends { name?: string | null; email?: string | null }>(sender: T | null | undefined): T | undefined {
  if (!sender) return undefined;
  if (!sender.name) return sender;
  const name = shownSenderName(sender.name, sender.email);
  return name === sender.name ? sender : { ...sender, name };
}
