import { foldCase } from '@/lib/lower-case-same-length';

/**
 * Whether a text, such as a file name, has every word of `query` somewhere in
 * it. A quoted phrase counts as one word, and the `*` after a word is dropped,
 * so that what finds text inside files finds their names as well.
 */
export function wordMatcher(query: string): (text: string) => boolean {
  const words = [...foldCase(query).matchAll(/"([^"]*)"?|([^\s"]+)/g)]
    .map(([, phrase, word]) => (phrase ?? word).trim().replace(/\*+$/, ''))
    .filter(Boolean);
  return (text) => {
    const folded = foldCase(text);
    return words.every((word) => folded.includes(word));
  };
}
