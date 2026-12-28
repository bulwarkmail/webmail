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
/** A tag, a comment or a declaration starts. */
const MARKUP = /<[a-z/!?]/gi;
/** Inside SVG and MathML a <style> is read like any element: tags and comments in it are no CSS. */
const FOREIGN = /<(?:svg|math)/i;

/** More templates than this in one mail, nested or not, become plain elements. Mail has none. */
const MAX_TEMPLATES = 100;
const TEMPLATE_START = /<template(?=[\t\n\f\r />])/gi;

/** As many tags inside one value without quotes are read one by one; mail has none. */
const MAX_BARE_READINGS = 3;

/**
 * As many style tags that end at the same end tag are judged one by one, and
 * as many beside them that stand in comments. Mail has one or two of each.
 */
const MAX_SHEET_READINGS = 3;
const MAX_COMMENT_READINGS = 1;

const TAB = 0x09, LF = 0x0a, FF = 0x0c, CR = 0x0d, SPACE = 0x20, SLASH = 0x2f, EQUALS = 0x3d, GT = 0x3e;

/** The HTML parser's white space; everything else past it is part of a name or a value. */
const isSpace = (code: number) => code === SPACE || code === LF || code === TAB || code === CR || code === FF;

/** The named references that matter to the CSS tokenizer; numeric ones are decoded as they are. */
const REFERENCES: Record<string, string> = {
  quot: '"', QUOT: '"', apos: "'", amp: '&', AMP: '&', lt: '<', LT: '<', gt: '>', GT: '>',
  lpar: '(', rpar: ')', lsqb: '[', lbrack: '[', rsqb: ']', rbrack: ']', lcub: '{', lbrace: '{', rcub: '}', rbrace: '}',
  ast: '*', midast: '*', sol: '/', bsol: '\\', num: '#', commat: '@', NewLine: '\n', Tab: '\t',
};

/** Any of them, a number, or one of the old ones, which are also read without their `;`. */
const REFERENCE = new RegExp(`&(?:#(?:[xX]([0-9a-fA-F]+)|([0-9]+));?|(${Object.keys(REFERENCES).join('|')});|(quot|QUOT|amp|AMP|lt|LT|gt|GT))`, 'g');

export function decodeReferences(text: string, inAttribute: boolean): string {
  if (!text.includes('&')) return text;
  return text.replace(REFERENCE, (match: string, hex: string | undefined, dec: string | undefined, name: string | undefined, bare: string | undefined, at: number) => {
    if (name) return REFERENCES[name];
    // In an attribute only when no letter, digit or `=` follows.
    if (bare) return inAttribute && /[=0-9a-z]/i.test(text[at + match.length] ?? '') ? match : REFERENCES[bare];
    const code = hex ? parseInt(hex, 16) : parseInt(dec!, 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
  });
}

/** Where the levels open: the places OPENER finds, by a loop that keeps up with a text full of them. */
function openerPlaces(text: string): number[] {
  const places: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x7b || code === 0x28 || code === 0x5b) places.push(i);
    else if (code === 0x26 && /^&(?:#|l(?:brac|cub|par|sqb))/.test(text.slice(i, i + 6))) places.push(i);
  }
  return places;
}

/** Where a value without quotes that starts at `i` ends. */
function endOfBareValue(html: string, i: number): number {
  for (; i < html.length; i++) {
    const code = html.charCodeAt(i);
    if (code === GT || isSpace(code)) break;
  }
  return i;
}

/** Where the tag name `i` is in ends. */
function endOfTagName(html: string, i: number): number {
  for (; i < html.length; i++) {
    const code = html.charCodeAt(i);
    if (code === GT || code === SLASH || isSpace(code)) break;
  }
  return i;
}

function skipSpace(html: string, i: number): number {
  while (i < html.length && isSpace(html.charCodeAt(i))) i++;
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

/**
 * Where the start tag whose name ends at `i` ends, read as the parser does:
 * negative when it closes itself (`/>`), 0 when the reader stopped it.
 */
function readTag(html: string, i: number, reader: TagReader): number {
  while (i < html.length) {
    if (!reader.enter(i)) return 0;
    const code = html.charCodeAt(i);
    if (code === GT) return html.charCodeAt(i - 1) === SLASH ? -(i + 1) : i + 1;
    if (code === SLASH || isSpace(code)) {
      i++;
      continue;
    }
    // An attribute's name (a leading `=` belongs to it), then its value.
    i++;
    for (; i < html.length; i++) {
      const next = html.charCodeAt(i);
      if (next === EQUALS || next === GT || next === SLASH || isSpace(next)) break;
    }
    i = skipSpace(html, i);
    if (html.charCodeAt(i) !== EQUALS) continue;
    i = skipSpace(html, i + 1);
    const quote = html[i];
    if (quote === '"' || quote === "'") {
      const close = html.indexOf(quote, i + 1);
      reader.quoted(i + 1, close < 0 ? html.length : close);
      i = close < 0 ? html.length : close + 1;
    } else {
      i = reader.bare(i);
      // `<style a=b/>`: the slash is the value's.
      if (html.charCodeAt(i) === GT) return i + 1;
    }
  }
  return html.length;
}

interface Edit {
  start: number;
  end: number;
  replace: (text: string) => string;
}

// Every replacement keeps the length, so what surrounds it is parsed as before.
const withoutLevels = (text: string) => text.replace(OPENER, ' ');
const withoutMarkup = (text: string) => text.replace(/<!--/g, '    ').replace(/-->/g, '   ').replace(/<(?=[a-z/!?])/gi, ' ');
const withoutBoth = (text: string) => withoutLevels(withoutMarkup(text));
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

/**
 * Says of places asked for in rising order where the comment (or what looks
 * like one) that each stands in closes; Infinity for a place in none. The
 * comments are found on the way, so all the answers together read the text once.
 */
function commentReader(html: string): (at: number) => number {
  let open = -1;
  let nextOpen = html.indexOf('<!--');
  let close = -1;
  return (at) => {
    while (nextOpen >= 0 && nextOpen <= at) {
      open = nextOpen;
      nextOpen = html.indexOf('<!--', open + 1);
    }
    if (open < 0) return Infinity;
    if (close < open + 2) {
      close = html.indexOf('-->', open + 2);
      if (close < 0) close = Infinity;
    }
    return close > at ? close : Infinity;
  };
}

function placesOf(html: string, pattern: RegExp): number[] {
  const places: number[] = [];
  pattern.lastIndex = 0;
  for (let match = pattern.exec(html); match; match = pattern.exec(html)) places.push(match.index);
  return places;
}

/** How many of `places`, which are in order, lie from `start` on and before `end`. */
function countBetween(places: number[], start: number, end: number): number {
  const before = (at: number) => {
    let low = 0;
    let high = places.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (places[middle] < at) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  return before(end) - before(start);
}

/** A `<style` tag at `at`, whose text runs from `start` to `end`. */
interface Sheet {
  at: number;
  start: number;
  end: number;
  selfClosing: boolean;
  /** Where the comment the tag stands in closes. */
  commentEnd: number;
}

/** What has to change before `html` may be parsed. Its cost grows in step with the text, however it is written. */
function findEdits(html: string): Edit[] {
  const edits: Edit[] = [];
  const openers = openerPlaces(html);
  if (openers.length <= MAX_CSS_NESTING) return edits;
  const mayNest = (start: number, end: number) => countBetween(openers, start, end) > MAX_CSS_NESTING;

  // Attribute values, in everything that can be a start tag. A tag in a comment
  // or a script is read the same way, its values begin where the parser would
  // begin them. Readings that meet between two attributes go on as one.
  const entered = new Uint32Array(html.length);
  const tagEnds: number[] = [];
  const judge = (start: number, end: number) => {
    if (!mayNest(start, end)) return;
    if (cssNestsDeeperThan(decodeReferences(html.slice(start, end), true), MAX_CSS_NESTING)) {
      edits.push({ start, end, replace: withoutLevels });
    }
  };
  // The last run a value without quotes was read in: from the first value to their common end.
  let run = { start: 0, end: 0, readings: 0 };
  let metAt = 0;
  const reader: TagReader = {
    enter: (at) => {
      metAt = at;
      if (entered[at]) return false;
      entered[at] = tagEnds.length + 1;
      return true;
    },
    quoted: judge,
    bare: (start) => {
      if (start < run.start || start >= run.end) run = { start, end: endOfBareValue(html, start), readings: 0 };
      if (++run.readings < MAX_BARE_READINGS) judge(start, run.end);
      else if (run.readings === MAX_BARE_READINGS && mayNest(run.start, run.end)) {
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
    nameEnd = endOfTagName(html, match.index + 2);
    // One that meets an earlier reading ends where that one did.
    tagEnds.push(readTag(html, nameEnd, reader) || tagEnds[entered[metAt] - 1]);
  }

  // Whether a `<style` is an element, or text in a comment or an attribute,
  // is the parser's to say. Each one is judged as if it were.
  const sheets: Sheet[] = [];
  const commentEnd = commentReader(html);
  STYLE_START.lastIndex = 0;
  for (let match = STYLE_START.exec(html); match; match = STYLE_START.exec(html)) {
    const tagEnd = tagEnds[entered[match.index + match[0].length] - 1];
    sheets.push({ at: match.index, start: Math.abs(tagEnd), end: html.length, selfClosing: tagEnd < 0, commentEnd: commentEnd(match.index) });
  }
  if (sheets.length === 0) return edits;
  sheets.sort((a, b) => a.start - b.start);
  STYLE_END.lastIndex = 0;
  let endTag = STYLE_END.exec(html);
  for (const sheet of sheets) {
    while (endTag && endTag.index < sheet.start) endTag = STYLE_END.exec(html);
    if (!endTag) break;
    sheet.end = endTag.index;
  }

  const foreignFrom = html.search(FOREIGN);
  const markup = foreignFrom < 0 ? null : placesOf(html, MARKUP);
  // From a tag in a comment to the next end tag lies the mail's own text:
  // there the tag loses its name, and the text stays as it is.
  const unname = (sheet: Sheet) => edits.push({ start: sheet.at, end: sheet.start, replace: withoutStyleName });
  // Sheets with the same end lie in each other. What is taken out of one is
  // out of all that start after it.
  let end = -1;
  let readings = 0;
  let commentReadings = 0;
  let done = false;
  for (const sheet of sheets) {
    if (sheet.end !== end) {
      end = sheet.end;
      readings = commentReadings = 0;
      done = false;
    }
    const { start } = sheet;
    const inComment = sheet.commentEnd < end;
    if (done && !inComment) continue;
    const foreign = markup !== null && foreignFrom < sheet.at;
    const hasMarkup = foreign && !sheet.selfClosing && countBetween(markup, start, end) > 0;
    const nests = mayNest(start, end);
    if (!hasMarkup && !nests) continue;
    if (inComment && ++commentReadings > MAX_COMMENT_READINGS) {
      unname(sheet);
      continue;
    }
    let css = html.slice(start, end);
    let foreignCss = css;
    let replace: Edit['replace'] | null = null;
    if (hasMarkup) {
      const plain = withoutWholeComments(css);
      if (plain === null) {
        // With its markup gone the sheet reads the same in both kinds of element.
        replace = withoutMarkup;
        css = withoutMarkup(css);
      }
      foreignCss = plain ?? css;
    }
    if (nests && ((!inComment && ++readings > MAX_SHEET_READINGS)
      || cssNestsDeeperThan(css, MAX_CSS_NESTING)
      || (foreign && cssNestsDeeperThan(decodeReferences(foreignCss, false), MAX_CSS_NESTING)))) {
      replace = replace ? withoutBoth : withoutLevels;
    }
    if (!replace) continue;
    if (inComment) {
      unname(sheet);
    } else {
      edits.push({ start, end, replace });
      done = true;
    }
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
  let out = html;
  // Taking brackets out can show others that a comment or a string held.
  for (let round = 0; round < 2; round++) {
    const edits = findEdits(out);
    if (edits.length === 0) return out;
    out = applyEdits(out, edits);
  }
  return findEdits(out).length === 0 ? out : withoutLevels(out);
}

/** Whether `html` names a tag `name` anywhere, by the characters that end a tag's name in the HTML parser. */
export function namesTag(html: string, name: 'html' | 'style' | 'table'): boolean {
  return new RegExp(`<${name}[\\t\\n\\f\\r />]`, 'i').test(html);
}
