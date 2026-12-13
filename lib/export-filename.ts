/** Names Windows keeps for devices, with or without an extension ("CON", "com1.txt"). */
const WINDOWS_RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;

const MAX_LENGTH = 50;

/** The first `max` user-perceived characters, so an emoji or an accent is never cut in half. */
function firstCharacters(text: string, max: number): string {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    let out = "";
    let count = 0;
    for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) {
      if (count++ === max) break;
      out += segment;
    }
    return out;
  }
  return Array.from(text).slice(0, max).join("");
}

/**
 * The stem of a file the user exports (a contact's .vcf, an event's .ics),
 * made from a title they typed: "Team Meeting", "Jürgen Müller". Letters of
 * any script and single spaces stay. Control characters count as spaces,
 * runs of whitespace become one space, and what file systems refuse
 * (\ / : * ? " < > |) becomes "_". Dots, spaces and "_" are trimmed off both
 * ends: a leading dot hides the file on macOS and Linux, and Windows drops a
 * trailing one. A long title is cut at 50 characters, a name Windows keeps
 * for a device gets a "_" in front, and `fallback` is used when nothing is left.
 */
export function exportFileStem(title: string, fallback: string): string {
  const cleaned = Array.from(title.normalize("NFC"), (ch) => {
    const code = ch.charCodeAt(0);
    if (code < 32 || code === 127) return " ";
    return '\\/:*?"<>|'.includes(ch) ? "_" : ch;
  })
    .join("")
    .replace(/\s+/g, " ")
    .replace(/_+/g, "_")
    .replace(/^[\s._]+|[\s._]+$/g, "");
  const stem = firstCharacters(cleaned, MAX_LENGTH).replace(/[\s._]+$/, "");
  if (!stem) return fallback;
  return WINDOWS_RESERVED.test(stem) ? `_${stem}` : stem;
}
