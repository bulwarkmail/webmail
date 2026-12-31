/** The text syntax of vCard (RFC 6350, and the 2.1/3.0 quirks): lines, parameters and escaped values. */

import { utf8Bytes } from "@/lib/utf8-bytes";

export function unfoldLines(vcf: string): string {
  // Normalize line endings first, then unfold continuation lines (RFC 6350 §3.2).
  // Continuation lines start with a single SPACE or TAB; we must handle both
  // CRLF (RFC-canonical) and LF-only files (common from Unix exporters).
  return vcf
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\n[ \t]/g, "");
}

// RFC 6868 parameter value encoding - used inside parameter values only.
// Caret-encoded sequences: ^n → LF, ^^ → ^, ^' → DQUOTE.
function decodeParamValue(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "^" && i + 1 < s.length) {
      const next = s[i + 1];
      if (next === "n") { out += "\n"; i++; continue; }
      if (next === "^") { out += "^"; i++; continue; }
      if (next === "'") { out += '"'; i++; continue; }
    }
    out += s[i];
  }
  return out;
}

// Split on delim, respecting DQUOTE-quoted spans (RFC 6350 §3.3 / §5).
export function splitRespectingQuotes(s: string, delim: string): string[] {
  const out: string[] = [];
  let buf = "";
  let inQuote = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"') {
      inQuote = !inQuote;
      buf += ch;
      continue;
    }
    if (ch === delim && !inQuote) {
      out.push(buf);
      buf = "";
      continue;
    }
    buf += ch;
  }
  out.push(buf);
  return out;
}

// Find the first ":" outside of a DQUOTE-quoted parameter value.
// Returns -1 when none. Needed because property params may carry quoted
// values that contain colons (e.g. ADR;LABEL="Suite 100:..." or X- params).
export function findValueColon(line: string): number {
  let inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { inQuote = !inQuote; continue; }
    if (ch === ":" && !inQuote) return i;
  }
  return -1;
}

// vCard properties may carry a group prefix: "item1.EMAIL:foo@bar".
// Split off the prefix and return it alongside the bare property name +
// params component. Apple exporters use the group to attach a label via a
// sibling "item1.X-ABLABEL:..." line, so the group has to survive parsing.
export function splitGroupPrefix(keyPart: string): { group: string; key: string } {
  const dot = keyPart.indexOf(".");
  if (dot < 0) return { group: "", key: keyPart };
  const before = keyPart.substring(0, dot);
  // Only treat as group if the segment before the dot has no ";" (which would
  // indicate it's actually a param boundary) and matches the RFC 6350 group
  // grammar (ALPHA / DIGIT / "-").
  if (before.includes(";")) return { group: "", key: keyPart };
  if (!/^[A-Za-z0-9-]+$/.test(before)) return { group: "", key: keyPart };
  return { group: before.toLowerCase(), key: keyPart.substring(dot + 1) };
}

// Apple wraps its built-in label names in a sentinel: "_$!<Anniversary>!$_".
export function decodeAppleLabel(value: string): string {
  const m = value.match(/^_\$!<(.*)>!\$_$/);
  return m ? m[1] : value;
}

// Inverse of decodeParamValue - used when we synthesize an X-ABLABEL param
// from a grouped sibling property so it survives the normal param plumbing.
export function encodeParamValue(s: string): string {
  return s.replace(/\^/g, "^^").replace(/"/g, "^'").replace(/\n/g, "^n");
}

// Strip URI scheme prefix from a value (e.g. "tel:+1-555" → "+1-555").
export function stripUriScheme(val: string, scheme: string): string {
  const prefix = `${scheme}:`;
  if (val.toLowerCase().startsWith(prefix)) return val.substring(prefix.length);
  return val;
}

export function parsePrefParam(params: Record<string, string>): number | undefined {
  if (params.PREF) {
    const n = parseInt(params.PREF, 10);
    if (!Number.isNaN(n)) return n;
  }
  // vCard 3.0 style: TYPE=PREF (no numeric value)
  if (params.TYPE && /\bPREF\b/i.test(params.TYPE)) return 1;
  return undefined;
}

/**
 * The logical lines of a vCard file: folded ones (RFC 6350 §3.2) in one piece,
 * and vCard 2.1 quoted-printable values, where a line ending in `=` goes on
 * in the next one. A space that starts the next line of such a value is part of its
 * text, not a fold. Only a property that says it is quoted-printable, as
 * ENCODING=... or in the short form ";QUOTED-PRINTABLE", has these breaks:
 * a base64 photo ends in `=` too.
 */
export function vcardLines(vcf: string): string[] {
  const result: string[] = [];
  // The current line's pieces, joined once at its end: a photo can run over many thousand lines.
  let pieces: string[] = [];
  let headerPieces: string[] = [];
  let inQuote = false;
  let headerDone = false;
  let quotedPrintable = false;

  const scanHeader = (piece: string) => {
    if (headerDone) return;
    for (let j = 0; j < piece.length; j++) {
      const ch = piece[j];
      if (ch === '"') { inQuote = !inQuote; continue; }
      if (ch === ":" && !inQuote) {
        headerPieces.push(piece.slice(0, j + 1));
        quotedPrintable = isQuotedPrintableHeader(headerPieces.join(""));
        headerPieces = [];
        headerDone = true;
        return;
      }
    }
    headerPieces.push(piece);
  };

  const end = () => { if (pieces.length > 0) result.push(pieces.join("")); };
  let i = 0;
  const len = vcf.length;
  while (i <= len) {
    let lineEnd = i;
    while (lineEnd < len && vcf.charCodeAt(lineEnd) !== 10 && vcf.charCodeAt(lineEnd) !== 13) {
      lineEnd++;
    }
    const line = vcf.slice(i, lineEnd);
    if (lineEnd < len) {
      i = vcf.charCodeAt(lineEnd) === 13 && vcf.charCodeAt(lineEnd + 1) === 10 ? lineEnd + 2 : lineEnd + 1;
    } else {
      i = len + 1;
    }

    const last = pieces.length - 1;
    if (last >= 0 && quotedPrintable && pieces[last].endsWith("=")) {
      pieces[last] = pieces[last].slice(0, -1);
      pieces.push(line);
      continue;
    }
    if (last >= 0 && (line.startsWith(" ") || line.startsWith("\t"))) {
      const rest = line.slice(1);
      pieces.push(rest);
      scanHeader(rest);
      continue;
    }
    end();
    pieces = [line];
    headerPieces = [];
    inQuote = false;
    headerDone = false;
    quotedPrintable = false;
    scanHeader(line);
  }
  end();
  return result;
}

const isQuotedPrintableHeader = (header: string) =>
  /;(?:ENCODING=)?QUOTED-PRINTABLE[;:]/i.test(header);

export function decodeQuotedPrintable(input: string, charset?: string): string {
  const cleaned = input.replace(/=\r?\n/g, "");
  const label = (charset || "utf-8").toLowerCase();
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(label);
  } catch {
    decoder = new TextDecoder("utf-8");
  }
  let out = "";
  const bytes: number[] = [];
  const flush = () => {
    if (bytes.length === 0) return;
    out += decoder.decode(new Uint8Array(bytes));
    bytes.length = 0;
  };
  let i = 0;
  while (i < cleaned.length) {
    const ch = cleaned[i];
    if (ch === "=" && i + 2 < cleaned.length) {
      const hex = cleaned.substring(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        bytes.push(parseInt(hex, 16));
        i += 3;
        continue;
      }
    }
    const cp = cleaned.codePointAt(i)!;
    if (cp < 0x80) {
      bytes.push(cp);
      i += 1;
    } else {
      // Literal non-ASCII characters are already Unicode from file decoding;
      // clamping them to a byte would corrupt UTF-8 and multi-byte text.
      flush();
      out += String.fromCodePoint(cp);
      i += cp > 0xffff ? 2 : 1;
    }
  }
  flush();
  return out;
}

// One pass, so an escaped backslash can't pair up with the next character.
// \: isn't a vCard escape, but Google Contacts writes it.
export function decodeValue(raw: string): string {
  return raw.replace(/\\([\\,;:nN])/g, (_, c: string) =>
    c === "n" || c === "N" ? "\n" : c
  );
}

// The decoded parts of a list or structured value (N, ADR, ORG, CATEGORIES):
// an escaped separator is part of its text.
export function splitValue(raw: string, delim: string): string[] {
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "\\") {
      i++;
    } else if (raw[i] === delim) {
      parts.push(raw.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(raw.slice(start));
  return parts.map(decodeValue);
}

export function encodeValue(val: string): string {
  return val
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|[\r\n\u0085\u2028\u2029]/g, "\\n");
}

// A parameter's value as written into a line: quoted and RFC 6868 encoded
// when it holds a character that would end it.
export function paramValue(val: string): string {
  return /[:;,"^\n]/.test(val) ? `"${encodeParamValue(val)}"` : val;
}

export function parseParams(paramStr: string): Record<string, string> {
  const params: Record<string, string> = {};
  if (!paramStr) return params;
  const parts = splitRespectingQuotes(paramStr, ";");
  for (const part of parts) {
    if (!part) continue;
    const eq = part.indexOf("=");
    if (eq > 0) {
      const name = part.substring(0, eq).toUpperCase();
      // Strip surrounding DQUOTE if present (RFC 6350 §3.3). Pre-decode there
      // are no literal LFs in a parameter value (those arrive as "^n" via
      // RFC 6868), so we don't need the dotAll flag.
      const rawVal = part.substring(eq + 1).replace(/^"(.*)"$/, "$1");
      const paramVal = decodeParamValue(rawVal);
      // "TYPE=CELL;TYPE=VOICE" is the same list as "TYPE=CELL,VOICE".
      params[name] = name === "TYPE" && params.TYPE ? `${params.TYPE},${paramVal}` : paramVal;
    } else {
      const upper = part.toUpperCase();
      if (upper === "QUOTED-PRINTABLE" || upper === "BASE64") {
        params.ENCODING = upper;
      } else if (["WORK", "HOME", "CELL", "FAX", "VOICE", "PREF", "PAGER", "VIDEO", "TEXT", "TEXTPHONE", "PGP", "X509"].includes(upper)) {
        params.TYPE = params.TYPE ? `${params.TYPE},${upper}` : upper;
      }
    }
  }
  return params;
}

export function hasUriScheme(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(value);
}

// What ends a line for some reader, and the other characters a line can't hold; TAB stays.
// eslint-disable-next-line no-control-regex
const NOT_IN_A_LINE = /[\x00-\x08\x0a-\x1f\x7f\u0085\u2028\u2029]/g;

// One content line, whatever its value holds: a number, an address or a URI
// from a card is written as it came, and a line break in it would start a
// property, or a whole card, of its own.
//
// RFC 6350 §3.2: lines SHOULD be folded at 75 octets, and a fold must not
// split a multi-octet UTF-8 character. A continuation starts with one space.
export function foldLine(line: string): string {
  const out: string[] = [];
  let current = "";
  let octets = 0;
  for (const char of line.replace(NOT_IN_A_LINE, "")) {
    const size = utf8Bytes(char);
    const limit = out.length === 0 ? 75 : 74;
    if (octets + size > limit) {
      out.push(current);
      current = "";
      octets = 0;
    }
    current += char;
    octets += size;
  }
  out.push(current);
  return out.join("\r\n ");
}
