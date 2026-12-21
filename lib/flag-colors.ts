/**
 * Flag colors as Apple Mail and others store them: three keywords next to
 * `$flagged` whose bits pick one of seven colors (RFC 9979 section 3).
 * Stalwart returns keywords in lowercase, so they are compared that way.
 */
import type { Email } from "@/lib/jmap/types";
import { KEYWORD_FLAGGED, keywordPointer } from "@/lib/jmap/patch-pointer";

/** `$mailflagbit0` to `$mailflagbit2`: bit 0, 1 and 2 of the color. */
export const FLAG_COLOR_KEYWORDS = ["$mailflagbit0", "$mailflagbit1", "$mailflagbit2"] as const;

/** The colors by the number their bits make. All three bits set names none. */
export const FLAG_COLORS = ["red", "orange", "yellow", "green", "blue", "purple", "gray"] as const;

export type FlagColor = (typeof FLAG_COLORS)[number];

/** What unstarring takes off: `$flagged` and the color bits with it, as the RFC asks. */
export const STAR_KEYWORDS: readonly string[] = [KEYWORD_FLAGGED, ...FLAG_COLOR_KEYWORDS];

/** The Email/set patch that stars a message, or unstars it (STAR_KEYWORDS). */
export function starPatch(starred: boolean): Record<string, true | null> {
  return starred
    ? { [keywordPointer(KEYWORD_FLAGGED)]: true }
    : Object.fromEntries(STAR_KEYWORDS.map((keyword) => [keywordPointer(keyword), null]));
}

/** `keywords` starred or unstarred, as starPatch writes it: unstarring takes the color bits off too. */
export function withStar(keywords: Record<string, boolean> | undefined, starred: boolean): Record<string, boolean> {
  const next = { ...keywords };
  if (starred) next[KEYWORD_FLAGGED] = true;
  else for (const keyword of STAR_KEYWORDS) delete next[keyword];
  return next;
}

/** The flag color of a starred message; none when it isn't starred. */
export function flagColorOf(keywords: Email["keywords"] | undefined): FlagColor | undefined {
  if (!keywords?.[KEYWORD_FLAGGED]) return undefined;
  const bits = FLAG_COLOR_KEYWORDS.reduce((sum, keyword, bit) => sum + (keywords[keyword] ? 1 << bit : 0), 0);
  return FLAG_COLORS[bits];
}

/** A conversation's flag color: that of its newest starred message (`emails` newest first). */
export function conversationFlagColor(emails: Email[]): FlagColor | undefined {
  return flagColorOf(emails.find((email) => email.keywords?.[KEYWORD_FLAGGED])?.keywords);
}

/** The keyword changes that star a message in `color`: `$flagged` and exactly that color's bits. */
export function flagColorChanges(color: FlagColor): Record<string, boolean> {
  const bits = FLAG_COLORS.indexOf(color);
  return {
    [KEYWORD_FLAGGED]: true,
    ...Object.fromEntries(FLAG_COLOR_KEYWORDS.map((keyword, bit) => [keyword, (bits & (1 << bit)) !== 0])),
  };
}

/**
 * Each color's star. Mid tones, so the star reads on light and dark backgrounds
 * alike. Yellow is a lighter fill with a darker outline, so it doesn't look like
 * the amber star of a flag without color bits.
 */
export const FLAG_COLOR_STAR_CLASS: Record<FlagColor, string> = {
  red: "fill-red-500 text-red-500",
  orange: "fill-orange-500 text-orange-500",
  yellow: "fill-yellow-300 text-yellow-500",
  green: "fill-green-500 text-green-500",
  blue: "fill-blue-500 text-blue-500",
  purple: "fill-purple-500 text-purple-500",
  gray: "fill-gray-400 text-gray-400",
};

/**
 * A starred message's star. Red is a flag without color bits, which is every
 * star set before colors (or by a client without them), so it keeps the usual
 * amber star.
 */
export function flagStarClass(color: FlagColor | undefined): string {
  return color && color !== "red" ? FLAG_COLOR_STAR_CLASS[color] : "fill-amber-400 text-amber-400";
}
