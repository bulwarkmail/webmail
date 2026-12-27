import { BLANK_RUN, displayText } from './bidi';
import { toAsciiEmail } from './idn';

/**
 * The name a mail gives its sender, as it is shown. Anyone can write
 * anything into it, an address or a line of blanks included; the reader goes
 * by the address behind it, so the name must not pass for one. Replying,
 * searching and exporting keep the name as sent.
 */

const AT = /[@\uff20\ufe6b]/;
/** An address in brackets, as a mailbox is written; the last bracket may be missing. */
const BRACKETED = /[<([][^<>()[\]]*[@\uff20\ufe6b][^<>()[\]]*[>)\]]?/g;
const SEPARATORS = /([\s<>()[\]{}"'\u201c\u201d\u2018\u2019,;|]+)/;

/** Whether both are one address, whatever the letter case and the spelling of the domain. */
export const sameAddress = (a: string, b: string) => toAsciiEmail(a).toLowerCase() === toAsciiEmail(b).toLowerCase();

/** A dot in a domain; the ones of other scripts count as it does, before a letter or digit. */
const DOT = /\.|[\u2024\u3002\ufe52\uff0e\uff61][\p{L}\p{N}]/u;
/**
 * What is only drawn like a dot, the middle dots of Japanese or Catalan names
 * among them. These count where the word reads as a domain: Latin, Greek or
 * Cyrillic labels, and an ending people know from addresses.
 */
const LIKE_DOT = /[\u00b7\u0387\u0589\u16eb\u2022\u2027\u2219\u22c5\u2e31\u2e33\u30fb\ua4f8\ua60e\uff65]/u;
const LABEL = /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}-]+$/u;
const ENDINGS = new Set(('com net org edu gov mil int info biz name pro app dev io co me tv cc ai eu de at ch uk fr es it nl be lu se no dk fi is ie pt pl cz sk hu ro bg gr hr si ee lv lt '
  + 'us ca mx br ar cl au nz jp cn hk tw kr in sg za il tr ru ua bank shop online site xyz example test').split(' '));
const WORDS = new Set(['It', 'In', 'Is', 'Be', 'Me', 'No', 'At', 'Us', 'Shop', 'Online', 'Site', 'Bank', 'Pro', 'Name', 'App']);
/** What is drawn as nothing, or only on its neighbour: a domain reads the same with it. */
const UNSEEN = /[\p{Default_Ignorable_Code_Point}\p{M}]/gu;

function hasDot(domain: string): boolean {
  const seen = domain.replace(UNSEEN, '');
  if (DOT.test(seen)) return true;
  const labels = seen.split(LIKE_DOT);
  const ending = labels[labels.length - 1];
  // "Rock·It" is two words: an ending that is one too doesn't count when capitalised.
  if (WORDS.has(ending)) return false;
  return labels.length > 1 && labels.every((label) => LABEL.test(label)) && ENDINGS.has(ending.toLowerCase());
}

/** An at sign with a blank beside it, and the word after it. */
const SPACED_AT = /( ?)([@\uff20\ufe6b])( ?)([^\s<>()[\]{}"'\u201c\u201d\u2018\u2019,;|@\uff20\ufe6b]+)/g;

/** Whether a word is an address: something, an at sign, and a domain with a dot. */
function isAddress(word: string): boolean {
  const at = word.search(AT);
  return at > 0 && hasDot(word.slice(at + 1));
}

/** `text` with an address of another domain than `email`'s in one word, also when it was written with blanks around its at sign. */
function joinAddresses(text: string, email: string | null | undefined): string {
  const own = (email ?? '').split('@').pop()!.toLowerCase();
  return text.replace(SPACED_AT, (match, before: string, at: string, after: string, domain: string) =>
    ((before || after) && hasDot(domain) && domain.toLowerCase() !== own ? at + domain : match));
}

/**
 * `name` on one line, without what reorders or hides text, and without an
 * address that isn't the sender's: `Ann <ann@bank.example>` is shown as
 * "Ann", `'ann@corp.example' via Team` as "'ann' via Team". A name that is
 * nothing but another address gives way to the real one.
 */
export function shownSenderName(name: string | null | undefined, email: string | null | undefined): string {
  const text = displayText(name).replace(BLANK_RUN, ' ').trim();
  if (!AT.test(text)) return text;
  const words = joinAddresses(text, email)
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
  if (!says) return ownWord && !foreign ? kept.join('').replace(BLANK_RUN, ' ').trim() : (email ?? '');
  return kept.join('').replace(BLANK_RUN, ' ').trim();
}

/** A sender as shown: the same address, its name through shownSenderName. */
export function shownSender<T extends { name?: string | null; email?: string | null }>(sender: T | null | undefined): T | undefined {
  if (!sender) return undefined;
  if (!sender.name) return sender;
  const name = shownSenderName(sender.name, sender.email);
  return name === sender.name ? sender : { ...sender, name };
}
