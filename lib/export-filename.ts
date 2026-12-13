/**
 * The stem of a file the user exports (a contact's .vcf, an event's .ics),
 * made from a title they typed. Letters of any script stay ("Jürgen_Müller");
 * control characters, whitespace, dots and what file systems refuse
 * (\ / : * ? " < > |) become "_", runs of "_" collapse and none are left at
 * the ends. A leading dot would hide the file on macOS and Linux, and a long
 * title is cut at 50 characters. `fallback` is used when nothing is left.
 */
export function exportFileStem(title: string, fallback: string): string {
  const safe = Array.from(title.normalize("NFC"), (ch) => (ch.charCodeAt(0) < 32 || '\\/:*?"<>|.'.includes(ch) || /\s/.test(ch) ? "_" : ch))
    .join("")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
  return safe.substring(0, 50) || fallback;
}
