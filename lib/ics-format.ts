/**
 * Writing iCalendar content lines (RFC 5545), for the calendar export and
 * the iMIP messages the client sends.
 */

const MAX_LINE_OCTETS = 75;
const utf8 = new TextEncoder();

// What ends a line for some reader, and the other characters a content line
// can't hold (RFC 5545 §3.1); TAB stays.
// eslint-disable-next-line no-control-regex
const NOT_IN_A_LINE = /[\x00-\x08\x0a-\x1f\x7f\u0085\u2028\u2029]/g;

// One content line, whatever its value holds: an address, a date or a URI
// from an event is written as it came, and a line break in it would start a
// property, or a whole event, of its own.
//
// RFC 5545 §3.1: lines of at most 75 octets, folded between characters. Cut
// by UTF-16 units, a fold could split an emoji, which the file then held as
// two U+FFFD.
export function foldIcsLine(line: string): string {
  const chunks: string[] = [];
  let chunk = "";
  let octets = 0;
  for (const char of line.replace(NOT_IN_A_LINE, '')) {
    const size = utf8.encode(char).length;
    if (octets + size > MAX_LINE_OCTETS) {
      chunks.push(chunk);
      chunk = " ";
      octets = 1;
    }
    chunk += char;
    octets += size;
  }
  chunks.push(chunk);
  return chunks.join("\r\n");
}

// RFC 5545 §3.3.11 - escape backslash, semicolon, comma, and newline in TEXT
// values. Unescaped, a title like "1,2;3" or a multi-line description
// corrupts the component.
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|[\r\n\u0085\u2028\u2029]/g, "\\n");
}

// RFC 5545 §3.2: a parameter value holding ":", ";" or "," is quoted, and
// can't hold a DQUOTE or a line break. Unquoted, "CN=Ops: Alice" ended the
// parameters at the colon.
export function icsParamValue(value: string): string {
  const clean = value.replace(/"/g, "'").replace(/[\r\n]+/g, " ");
  return /[:;,]/.test(clean) ? `"${clean}"` : clean;
}
