/**
 * A value that names one line: a header or address to compare, a folder, an
 * address to forward to, a keyword. Line breaks become one space. A header
 * holds none after unfolding, so such a value never matched as it was; and
 * a script carrying it would show the next reader lines that are no part of
 * any rule.
 */
export function singleLine(value: string): string {
  return value.replace(/[\r\n\u0085\u2028\u2029]+/g, ' ');
}
