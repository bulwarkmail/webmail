/**
 * `text` in lower case, with every character at the position it had: the
 * Turkish capital I with a dot is the only one that gets longer in lower
 * case. For places that search the copy and cut the original.
 */
export function lowerCaseSameLength(text: string): string {
  return text.replace(/\u0130/g, 'i').toLowerCase();
}
