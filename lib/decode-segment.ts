/**
 * A percent-decoded part of an address. A malformed %-sequence is a broken
 * link, not a crash: the text is used as it is.
 */
export function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
