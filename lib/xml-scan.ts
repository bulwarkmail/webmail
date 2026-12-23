/**
 * XML read tag by tag before a browser's parser gets it, for the checks that
 * decide whether it may. The browser's XML parser builds the elements of
 * XHTML and SVG as in a page and reads their styles while it parses, so what
 * those hold has to be judged on the text.
 *
 * Strict where XML is: text this reader can't follow is refused, never passed
 * on. A document type is refused as well, since what its entities stand for
 * can't be seen in the text. Each character is read once.
 */

export interface XmlAttribute {
  /** As written, with its prefix. */
  name: string;
  /** With its references replaced. */
  value: string;
  /** Where the value stands in the text, without its quotes. */
  start: number;
  end: number;
}

/** Each may return false to stop: the text is refused then. */
export interface XmlVisitor {
  open?: (name: string, attributes: XmlAttribute[]) => boolean | void;
  /** Also after a tag that closes itself. */
  close?: () => boolean | void;
  /** Text between tags with its references replaced, or a CDATA section as it is. */
  text?: (text: string) => boolean | void;
  /** `target` names a processing instruction, the XML declaration (`xml`) included. */
  instruction?: (target: string) => boolean | void;
}

const REFERENCE = /&(?:#x([0-9a-fA-F]+);|#([0-9]+);|(amp|lt|gt|quot|apos);)?/g;
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Text with its character references and the five named ones replaced; null when it holds another `&`. */
function decodeReferences(text: string): string | null {
  if (!text.includes('&')) return text;
  let known = true;
  const out = text.replace(REFERENCE, (match, hex?: string, dec?: string, name?: string) => {
    if (name) return NAMED[name];
    const code = hex ? parseInt(hex, 16) : dec ? parseInt(dec, 10) : 0;
    if (code > 0 && code <= 0x10ffff) return String.fromCodePoint(code);
    known = false;
    return match;
  });
  return known ? out : null;
}

const isSpace = (code: number) => code === 0x20 || code === 0x0a || code === 0x09 || code === 0x0d;

/** Where the name that starts at `i` ends; `i` itself when none does. */
function endOfName(source: string, i: number): number {
  for (; i < source.length; i++) {
    const code = source.charCodeAt(i);
    // White space, `/`, `>`, `=`, `<`, the quotes and `&` are in no name.
    if (isSpace(code) || code === 0x2f || code === 0x3e || code === 0x3d || code === 0x3c || code === 0x22 || code === 0x27 || code === 0x26) break;
  }
  return i;
}

function skipSpace(source: string, i: number): number {
  while (isSpace(source.charCodeAt(i))) i++;
  return i;
}

/** Reads `source` and tells `visitor` what is in it; false when it isn't XML this reader follows, or a visitor said no. */
export function scanXml(source: string, visitor: XmlVisitor): boolean {
  // The names of the open elements: an end tag closes the innermost one.
  const open: string[] = [];
  const stopped = (answer: boolean | void) => answer === false;
  let i = 0;
  while (i < source.length) {
    const tag = source.indexOf('<', i);
    const textEnd = tag < 0 ? source.length : tag;
    if (textEnd > i) {
      const text = decodeReferences(source.slice(i, textEnd));
      if (text === null || stopped(visitor.text?.(text))) return false;
    }
    if (tag < 0) break;

    const next = source[tag + 1];
    if (next === '!') {
      const comment = source.startsWith('<!--', tag);
      if (!comment && !source.startsWith('<![CDATA[', tag)) return false;
      const start = tag + (comment ? 4 : 9);
      const end = source.indexOf(comment ? '-->' : ']]>', start);
      if (end < 0) return false;
      if (!comment && stopped(visitor.text?.(source.slice(start, end)))) return false;
      i = end + 3;
      continue;
    }
    if (next === '?') {
      const end = source.indexOf('?>', tag + 2);
      if (end < 0) return false;
      const target = /^[^\t\n\r ]*/.exec(source.slice(tag + 2, Math.min(end, tag + 102)))![0];
      if (stopped(visitor.instruction?.(target))) return false;
      i = end + 2;
      continue;
    }
    if (next === '/') {
      const nameEnd = endOfName(source, tag + 2);
      if (open.pop() !== source.slice(tag + 2, nameEnd)) return false;
      i = skipSpace(source, nameEnd);
      if (source[i] !== '>' || stopped(visitor.close?.())) return false;
      i++;
      continue;
    }

    i = endOfName(source, tag + 1);
    const name = source.slice(tag + 1, i);
    if (!name) return false;
    const attributes: XmlAttribute[] = [];
    let selfClosing = false;
    for (;;) {
      i = skipSpace(source, i);
      if (source[i] === '>') break;
      if (source[i] === '/' && source[i + 1] === '>') {
        selfClosing = true;
        i++;
        break;
      }
      const nameEnd = endOfName(source, i);
      const attribute = source.slice(i, nameEnd);
      i = skipSpace(source, nameEnd);
      if (!attribute || source[i] !== '=') return false;
      i = skipSpace(source, i + 1);
      const quote = source[i];
      if (quote !== '"' && quote !== "'") return false;
      const start = i + 1;
      const end = source.indexOf(quote, start);
      if (end < 0) return false;
      const raw = source.slice(start, end);
      const value = raw.includes('<') ? null : decodeReferences(raw);
      if (value === null) return false;
      attributes.push({ name: attribute, value, start, end });
      i = end + 1;
    }
    i++;
    if (stopped(visitor.open?.(name, attributes))) return false;
    if (!selfClosing) open.push(name);
    else if (stopped(visitor.close?.())) return false;
  }
  return open.length === 0;
}

/** The namespaces whose elements a browser builds as in a page. */
const PAGE_NAMESPACE = /w3\.org\/(?:1999\/xhtml|2000\/svg|1998\/Math)/;

/**
 * Parses XML that only its data is wanted of (an Office part, a server's
 * answer); null when it isn't XML or has a document type. Elements in the
 * namespaces of XHTML, SVG and MathML come out as plain XML elements of the
 * same name: LibreOffice declares XHTML in every document, so naming it is no
 * reason to refuse one. Everything else is as the browser reads it.
 */
export function parseXmlData(source: string): Document | null {
  let xml = source;
  // Only a namespace written out, or one with references in it, needs the reading.
  if (PAGE_NAMESPACE.test(source) || source.includes('&#')) {
    let out = '';
    let at = 0;
    const read = scanXml(source, {
      open: (_name, attributes) => {
        for (const attribute of attributes) {
          const page = /^xmlns(?::|$)/.test(attribute.name) && PAGE_NAMESPACE.exec(attribute.value);
          if (!page) continue;
          out += `${source.slice(at, attribute.start)}urn:${page[0]}`;
          at = attribute.end;
        }
      },
    });
    if (!read) return null;
    xml = out + source.slice(at);
  } else if (/<!DOCTYPE/i.test(source)) {
    return null;
  }
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  return doc.getElementsByTagName('parsererror').length > 0 ? null : doc;
}
