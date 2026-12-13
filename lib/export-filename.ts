/**
 * Names Windows keeps for devices, with or without an extension ("CON",
 * "com1.txt"). Spaces before the extension don't count ("CON .txt"), and
 * COM and LPT take the superscript digits too.
 */
const WINDOWS_RESERVED = /^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])\s*(\..*)?$/i;

const MAX_LENGTH = 50;
/** A hard cap in UTF-16 units: one grapheme can carry any number of combining marks. */
const MAX_UNITS = 100;

/** Code points of `text` from the start, as many as fit in `units` UTF-16 units. */
function codePointsWithin(text: string, units: number): string {
  let out = "";
  for (const ch of text) {
    if (out.length + ch.length > units) break;
    out += ch;
  }
  return out;
}

/**
 * The first `max` user-perceived characters, so an emoji or an accent is never
 * cut in half, and never more than MAX_UNITS UTF-16 units. A first character
 * longer than that on its own (a letter with hundreds of combining marks) is
 * cut by code points.
 */
function firstCharacters(text: string, max: number): string {
  const pieces: Iterable<string> = typeof Intl !== "undefined" && "Segmenter" in Intl
    ? Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text), (s) => s.segment)
    : Array.from(text);
  let out = "";
  let count = 0;
  for (const piece of pieces) {
    if (count++ === max) break;
    if (out.length + piece.length > MAX_UNITS) return out || codePointsWithin(piece, MAX_UNITS);
    out += piece;
  }
  return out;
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
