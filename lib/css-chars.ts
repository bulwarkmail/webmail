/** The character classes of CSS Syntax 3 (by code unit, NaN past the end) and what starts at an index of a text. */

export const isDigit = (code: number) => code >= 0x30 && code <= 0x39;
export const isNewline = (code: number) => code === 0x0a || code === 0x0d || code === 0x0c;
export const isWhitespace = (code: number) => code === 0x20 || code === 0x09 || isNewline(code);
export const isHex = (code: number) => (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x46) || (code >= 0x61 && code <= 0x66);
export const isNameStart = (code: number) => (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code === 0x5f || code >= 0x80;
export const isNameChar = (code: number) => isNameStart(code) || (code >= 0x30 && code <= 0x39) || code === 0x2d;

/** `\` at `i` starts an escape (not a backslash before a line break, nor at the end). */
export function validEscape(s: string, i: number): boolean {
  return s.charCodeAt(i) === 0x5c && i + 1 < s.length && !isNewline(s.charCodeAt(i + 1));
}

/** A name starts at `i` (CSS Syntax 3, 4.3.9). */
export function startsName(s: string, i: number): boolean {
  const code = s.charCodeAt(i);
  if (code === 0x2d) {
    const next = s.charCodeAt(i + 1);
    return isNameStart(next) || next === 0x2d || validEscape(s, i + 1);
  }
  return isNameStart(code) || validEscape(s, i);
}

/** A number starts at `i`: a digit, or `+`, `-` or `.` before one (CSS Syntax 3, 4.3.10). */
export function startsNumber(s: string, i: number): boolean {
  const code = s.charCodeAt(i);
  if (code === 0x2b || code === 0x2d) {
    const next = s.charCodeAt(i + 1);
    return isDigit(next) || (next === 0x2e && isDigit(s.charCodeAt(i + 2)));
  }
  if (code === 0x2e) return isDigit(s.charCodeAt(i + 1));
  return isDigit(code);
}

/** Where the number starting at `i` ends: sign, digits, fraction, exponent. */
export function consumeNumber(s: string, i: number): number {
  let j = i;
  if (s.charCodeAt(j) === 0x2b || s.charCodeAt(j) === 0x2d) j++;
  while (isDigit(s.charCodeAt(j))) j++;
  if (s.charCodeAt(j) === 0x2e && isDigit(s.charCodeAt(j + 1))) {
    j += 2;
    while (isDigit(s.charCodeAt(j))) j++;
  }
  const e = s.charCodeAt(j);
  if (e === 0x45 || e === 0x65) {
    const next = s.charCodeAt(j + 1);
    const signed = next === 0x2b || next === 0x2d;
    if (isDigit(signed ? s.charCodeAt(j + 2) : next)) {
      j += signed ? 3 : 2;
      while (isDigit(s.charCodeAt(j))) j++;
    }
  }
  return j;
}
