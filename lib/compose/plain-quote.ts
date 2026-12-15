/**
 * Whether a line of a plain-text message the user writes is a quote line:
 * it starts with "> " or ">>", or is a bare ">". A line the user starts
 * with ">" and text right after it (">5 items") is their own text.
 */
export function isPlainQuoteLine(line: string): boolean {
  return /^(?:> |>>|>\s*$)/.test(line);
}
