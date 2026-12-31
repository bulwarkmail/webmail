/**
 * `text` in lower case, with every character at the position it had: the
 * Turkish capital I with a dot is the only one that gets longer in lower
 * case. For places that search the copy and cut the original.
 */
export function lowerCaseSameLength(text: string): string {
  return text.replace(/\u0130/g, 'i').toLowerCase();
}

/**
 * For finding what was typed in names and texts: lower case, with i, ı, I and
 * İ as one letter. Nothing says which language a name is in, and in lower
 * case alone "ipek" isn't in "İpek", nor "ışıl" in "IŞIL". Every character
 * keeps its position.
 */
export function foldCase(text: string): string {
  return lowerCaseSameLength(text).replace(/\u0131/g, 'i');
}
