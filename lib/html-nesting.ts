import { cssNestsDeeperThan } from './style-declarations';

/**
 * Browsers read nested CSS and nested <template>s by recursion, and some of
 * them end the page when it goes thousands of levels deep, already while HTML
 * is only parsed. So the depth is judged on the raw text, before any parser
 * gets it: in every <style> and every attribute, counting blocks and brackets
 * of every kind. Other elements need no limit, the HTML parser has its own.
 */

/** Levels of `{`, `(` and `[` kept. Mail, newsletters and Office's own CSS stay below ten. */
export const MAX_CSS_NESTING = 100;

/** A character that opens a level, or the character reference of one. */
const OPENER = /[{([]|&(?=#|l(?:brac|cub|par|sqb))/g;
// A tag's name ends where the HTML parser ends it. `\s` would take in more:
// after `</style` and a no-break space the parser is still inside the sheet.
const STYLE_START = /<style(?=[\t\n\f\r />])/gi;
const STYLE_END = /<\/style(?=[\t\n\f\r />])/gi;
const TAG_START = /<[a-z]/gi;
/** Inside SVG and MathML a <style> is read like any element: tags and comments in it are no CSS. */
const FOREIGN = /<(?:svg|math)/i;

/** More templates than this in one mail, nested or not, become plain elements. Mail has none. */
const MAX_TEMPLATES = 100;
const TEMPLATE_START = /<template(?=[\t\n\f\r />])/gi;

/** As many tags inside one value without quotes are read one by one; mail has none. */
const MAX_BARE_READINGS = 4;

const SPACE = /[\t\n\f\r ]/;

/** The named references that matter to the CSS tokenizer; numeric ones are decoded as they are. */
const REFERENCES: Record<string, string> = {
  quot: '"', QUOT: '"', apos: "'", amp: '&', AMP: '&', lt: '<', LT: '<', gt: '>', GT: '>',
  lpar: '(', rpar: ')', lsqb: '[', lbrack: '[', rsqb: ']', rbrack: ']', lcub: '{', lbrace: '{', rcub: '}', rbrace: '}',
  ast: '*', midast: '*', sol: '/', bsol: '\\', num: '#', commat: '@', NewLine: '\n', Tab: '\t',
};

function reference(name: string): string | null {
  return Object.prototype.hasOwnProperty.call(REFERENCES, name) ? REFERENCES[name] : null;
}

function decodeReferences(text: string, inAttribute: boolean): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(?:#(?:x([0-9a-f]+)|([0-9]+));?|([a-z]+;?))/gi, (match: string, hex: string | undefined, dec: string | undefined, name: string | undefined, at: number) => {
    if (hex || dec) {
      const code = hex ? parseInt(hex, 16) : parseInt(dec!, 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
    }
    const known = name!.endsWith(';') ? reference(name!.slice(0, -1)) : null;
    if (known !== null) return known;
    // The old ones are also read without their `;`, in an attribute only when no letter, digit or `=` follows.
    const bare = /^(?:quot|QUOT|amp|AMP|lt|LT|gt|GT)/.exec(name!)?.[0];
    if (!bare || (inAttribute && (bare !== name || /[=0-9a-z]/i.test(text[at + match.length] ?? '')))) return match;
    return reference(bare) + name!.slice(bare.length);
  });
}

function hasMoreOpenersThan(text: string, limit: number): boolean {
  if (text.length <= limit) return false;
  OPENER.lastIndex = 0;
  let count = 0;
  while (OPENER.test(text)) if (++count > limit) return true;
  return false;
}

/** Where a value without quotes that starts at `i` ends. */
function endOfBareValue(html: string, i: number): number {
  while (i < html.length && !/[\t\n\f\r >]/.test(html[i])) i++;
  return i;
}

interface TagReader {
  /** Asked at every place between two attributes; false stops the reading there. */
  enter: (at: number) => boolean;
  /** Gets each value in quotes, without them. */
  quoted: (start: number, end: number) => void;
  /** Gets the start of each value without quotes and says where it ends. */
  bare: (start: number) => number;
}

/** Where the start tag whose name ends at `i` ends, read as the parser does, and whether it closes itself (`/>`). */
function readTag(html: string, i: number, reader?: TagReader): { end: number; selfClosing: boolean } {
  while (i < html.length) {
    if (reader && !reader.enter(i)) break;
    const ch = html[i];
    if (ch === '>') return { end: i + 1, selfClosing: html[i - 1] === '/' };
    if (ch === '/' || SPACE.test(ch)) {
      i++;
      continue;
    }
    // An attribute's name (a leading `=` belongs to it), then its value.
    i++;
    while (i < html.length && !/[\t\n\f\r />=]/.test(html[i])) i++;
    while (i < html.length && SPACE.test(html[i])) i++;
    if (html[i] !== '=') continue;
    i++;
    while (i < html.length && SPACE.test(html[i])) i++;
    const quote = html[i];
    if (quote === '"' || quote === "'") {
      const close = html.indexOf(quote, i + 1);
      reader?.quoted(i + 1, close < 0 ? html.length : close);
      i = close < 0 ? html.length : close + 1;
    } else {
      i = reader ? reader.bare(i) : endOfBareValue(html, i);
      // `<style a=b/>`: the slash is the value's.
      if (html[i] === '>') return { end: i + 1, selfClosing: false };
    }
  }
  return { end: i, selfClosing: false };
}

interface Edit {
  start: number;
  end: number;
  replace: (text: string) => string;
}

// Every replacement keeps the length, so what surrounds it is parsed as before.
const withoutLevels = (text: string) => text.replace(OPENER, ' ');
const withoutMarkup = (text: string) => text.replace(/<!--|-->|<(?=[a-z/!?])/gi, (match) => ' '.repeat(match.length));
const withoutStyleName = (text: string) => text.replace(/^<s/i, '<x');

/**
 * A sheet as SVG and MathML read it when its only markup is whole comments, as
 * Word writes them around its CSS. Null for any other markup, where the end
 * found for the sheet may not be the end the parser finds.
 */
function withoutWholeComments(css: string): string | null {
  let out = '';
  let at = 0;
  for (let open = css.indexOf('<!--'); open >= 0; open = css.indexOf('<!--', at)) {
    const close = css.indexOf('-->', open + 4);
    // `<!-->`, `<!--->` and `--!>` end a comment too.
    if (close < 0 || /^-?>/.test(css.slice(open + 4, open + 6)) || css.slice(open, close).includes('--!>')) return null;
    out += css.slice(at, open);
    at = close + 3;
  }
  out += css.slice(at);
  return /<[a-z/!?]/i.test(out) ? null : out;
}

/** The tag at `at` stands in a comment (or what looks like one) that closes before `end`. */
function leavesComment(html: string, at: number, end: number): boolean {
  const open = html.lastIndexOf('<!--', at);
  if (open < 0) return false;
  const close = html.indexOf('-->', open + 2);
  return close > at && close < end;
}

/** What has to change before `html` may be parsed, or null when that takes too long to tell. */
function findEdits(html: string): Edit[] | null {
  const edits: Edit[] = [];
  // Overlapping candidates are read again; mail has a handful at most.
  let budget = html.length * 8;

  // Whether a `<style` is an element, or text in a comment or an attribute,
  // is the parser's to say. Each one is judged as if it were.
  const foreignFrom = html.search(FOREIGN);
  STYLE_START.lastIndex = 0;
  for (let match = STYLE_START.exec(html); match; match = STYLE_START.exec(html)) {
    const { end: start, selfClosing } = readTag(html, match.index + match[0].length);
    STYLE_END.lastIndex = start;
    const end = STYLE_END.exec(html)?.index ?? html.length;
    budget -= end - match.index;
    if (budget < 0) return null;
    let css = html.slice(start, end);
    // From a tag in a comment to the next end tag lies the mail's own text:
    // there the tag loses its name, and the text stays as it is.
    const unnamed = (): Edit | null => (leavesComment(html, match.index, end)
      ? { start: match.index, end: start, replace: withoutStyleName }
      : null);
    const foreign = foreignFrom >= 0 && foreignFrom < match.index;
    let foreignCss = css;
    if (foreign && !selfClosing) {
      const plain = withoutWholeComments(css);
      if (plain === null) {
        const edit = unnamed();
        // With its markup gone the sheet reads the same in both kinds of element.
        edits.push(edit ?? { start, end, replace: withoutMarkup });
        if (edit) continue;
        css = withoutMarkup(css);
      }
      foreignCss = plain ?? css;
    }
    if (!hasMoreOpenersThan(css, MAX_CSS_NESTING)) continue;
    if (cssNestsDeeperThan(css, MAX_CSS_NESTING)
      || (foreign && cssNestsDeeperThan(decodeReferences(foreignCss, false), MAX_CSS_NESTING))) {
      edits.push(unnamed() ?? { start, end, replace: withoutLevels });
    }
  }

  // Attribute values, in everything that can be a start tag. A tag in a comment
  // or a script is read the same way, its values begin where the parser would
  // begin them. Readings that meet between two attributes go on as one.
  const entered = new Uint8Array(html.length);
  const judge = (start: number, end: number) => {
    if (end - start <= MAX_CSS_NESTING) return;
    budget -= end - start;
    const value = html.slice(start, end);
    if (hasMoreOpenersThan(value, MAX_CSS_NESTING) && cssNestsDeeperThan(decodeReferences(value, true), MAX_CSS_NESTING)) {
      edits.push({ start, end, replace: withoutLevels });
    }
  };
  // The last run a value without quotes was read in: from the first value to their common end.
  let run = { start: 0, end: 0, readings: 0 };
  const reader: TagReader = {
    enter: (at) => {
      if (entered[at]) return false;
      entered[at] = 1;
      return true;
    },
    quoted: judge,
    bare: (start) => {
      if (start < run.start || start >= run.end) run = { start, end: endOfBareValue(html, start), readings: 0 };
      if (++run.readings < MAX_BARE_READINGS) judge(start, run.end);
      else if (run.readings === MAX_BARE_READINGS && hasMoreOpenersThan(html.slice(run.start, run.end), MAX_CSS_NESTING)) {
        edits.push({ start: run.start, end: run.end, replace: withoutLevels });
      }
      return run.end;
    },
  };
  let nameEnd = 0;
  TAG_START.lastIndex = 0;
  for (let match = TAG_START.exec(html); match; match = TAG_START.exec(html)) {
    // A tag that starts in another one's name ends its name at the same place.
    if (match.index < nameEnd) continue;
    nameEnd = match.index + 2;
    while (nameEnd < html.length && !/[\t\n\f\r />]/.test(html[nameEnd])) nameEnd++;
    readTag(html, nameEnd, reader);
    if (budget < 0) return null;
  }
  return edits;
}

function applyEdits(html: string, edits: Edit[]): string {
  // One after the other: ranges can overlap, and none moves another.
  const chunks = [...edits].sort((a, b) => a.start - b.start || b.end - a.end);
  let out = '';
  let at = 0;
  for (const edit of chunks) {
    if (edit.end <= at) continue;
    const start = Math.max(at, edit.start);
    out += html.slice(at, start) + edit.replace(html.slice(start, edit.end));
    at = edit.end;
  }
  return out + html.slice(at);
}

/**
 * `html` with the brackets taken out of every sheet and attribute that nests
 * them more than MAX_CSS_NESTING levels deep, so it means nothing any more.
 * Everything else, and so all other HTML, comes back byte for byte: how many
 * brackets the text of a mail has, and how they pair up, doesn't matter.
 */
export function boundNesting(html: string): string {
  return boundCss(boundTemplates(html));
}

function boundTemplates(html: string): string {
  const templates = html.match(TEMPLATE_START);
  return templates && templates.length > MAX_TEMPLATES ? html.replace(TEMPLATE_START, '<xemplate') : html;
}

function boundCss(html: string): string {
  if (!hasMoreOpenersThan(html, MAX_CSS_NESTING)) return html;
  let out = html;
  // Taking brackets out can show others that a comment or a string held.
  for (let round = 0; round < 4; round++) {
    const edits = findEdits(out);
    if (!edits) break;
    if (edits.length === 0) return out;
    out = applyEdits(out, edits);
  }
  return withoutLevels(out);
}

/** Whether `html` names a tag `name` anywhere, by the characters that end a tag's name in the HTML parser. */
export function namesTag(html: string, name: 'html' | 'style' | 'table'): boolean {
  return new RegExp(`<${name}[\\t\\n\\f\\r />]`, 'i').test(html);
}
