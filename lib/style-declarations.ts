/**
 * A style attribute read the way the browser's CSS tokenizer reads it (CSS
 * Syntax 3), in one pass: escapes decoded, comments skipped (but not inside
 * an unquoted url(), where `/*` is part of the address), strings and url()
 * taken whole. Each character is looked at once, so the cost stays linear
 * whatever a sender writes into the attribute.
 */
export interface DeclarationScan {
  /** The declaration as written, without its `;`. */
  text: string;
  /** The property name, decoded and lower-cased; empty when there is none. */
  property: string;
  /**
   * Something the browser would read differently from a complete
   * declaration: an unterminated string, comment or url(), a bad url(), or
   * brackets that don't pair up.
   */
  incomplete: boolean;
  /** At-rules (`@import`) inside the declaration. */
  atRule: boolean;
  /** Every function it calls, decoded and lower-cased (url() with a string included). */
  functions: string[];
  /** Every address it names: url() and src() contents, decoded. */
  urls: string[];
  /** Strings inside image-set(), image() or cross-fade(), which the browser loads like url(). */
  imageStrings: string[];
  /**
   * The declaration without comments and strings (each string written as
   * `""`), escapes decoded: what is left to read as words and functions.
   */
  plain: string;
}

const IMAGE_FUNCTIONS = new Set(['image-set', '-webkit-image-set', 'image', 'cross-fade', '-webkit-cross-fade']);

const isNewline = (code: number) => code === 0x0a || code === 0x0d || code === 0x0c;
const isWhitespace = (code: number) => code === 0x20 || code === 0x09 || isNewline(code);
const isHex = (code: number) => (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x46) || (code >= 0x61 && code <= 0x66);
const isNameStart = (code: number) => (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code === 0x5f || code >= 0x80;
const isNameChar = (code: number) => isNameStart(code) || (code >= 0x30 && code <= 0x39) || code === 0x2d;
const isNonPrintable = (code: number) => code <= 0x08 || code === 0x0b || (code >= 0x0e && code <= 0x1f) || code === 0x7f;

/** `\` at `i` starts an escape (not a backslash before a line break, nor at the end). */
function validEscape(s: string, i: number): boolean {
  return s.charCodeAt(i) === 0x5c && i + 1 < s.length && !isNewline(s.charCodeAt(i + 1));
}

/** The character an escape at `i` stands for, and where it ends. */
function consumeEscape(s: string, i: number): [string, number] {
  let j = i + 1;
  if (j >= s.length) return ['�', j];
  if (!isHex(s.charCodeAt(j))) return [s[j], j + 1];
  let k = j;
  while (k < s.length && k - j < 6 && isHex(s.charCodeAt(k))) k++;
  const code = parseInt(s.slice(j, k), 16);
  if (k < s.length && s.charCodeAt(k) === 0x0d && s.charCodeAt(k + 1) === 0x0a) k += 2;
  else if (k < s.length && isWhitespace(s.charCodeAt(k))) k++;
  j = k;
  const valid = code !== 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
  return [valid ? String.fromCodePoint(code) : '�', j];
}

function startsName(s: string, i: number): boolean {
  const code = s.charCodeAt(i);
  if (code === 0x2d) {
    const next = s.charCodeAt(i + 1);
    return isNameStart(next) || next === 0x2d || validEscape(s, i + 1);
  }
  return isNameStart(code) || validEscape(s, i);
}

function consumeName(s: string, i: number): [string, number] {
  let name = '';
  while (i < s.length) {
    const code = s.charCodeAt(i);
    if (isNameChar(code)) {
      name += s[i];
      i++;
    } else if (validEscape(s, i)) {
      const [ch, next] = consumeEscape(s, i);
      name += ch;
      i = next;
    } else {
      break;
    }
  }
  return [name, i];
}

const isDigit = (code: number) => code >= 0x30 && code <= 0x39;

/** A number starts at `i`: a digit, or `+`, `-` or `.` before one (CSS Syntax 3, 4.3.10). */
function startsNumber(s: string, i: number): boolean {
  const code = s.charCodeAt(i);
  if (code === 0x2b || code === 0x2d) {
    const next = s.charCodeAt(i + 1);
    return isDigit(next) || (next === 0x2e && isDigit(s.charCodeAt(i + 2)));
  }
  if (code === 0x2e) return isDigit(s.charCodeAt(i + 1));
  return isDigit(code);
}

/** Where the number starting at `i` ends: sign, digits, fraction, exponent. */
function consumeNumber(s: string, i: number): number {
  let j = i;
  if (s.charCodeAt(j) === 0x2b || s.charCodeAt(j) === 0x2d) j++;
  while (isDigit(s.charCodeAt(j))) j++;
  if (s.charCodeAt(j) === 0x2e && isDigit(s.charCodeAt(j + 1))) {
    j += 2;
    while (isDigit(s.charCodeAt(j))) j++;
  }
  const e = s.charCodeAt(j);
  if (e === 0x45 || e === 0x65) {
    const next = s.charCodeAt(j + 1);
    const signed = next === 0x2b || next === 0x2d;
    if (isDigit(signed ? s.charCodeAt(j + 2) : next)) {
      j += signed ? 3 : 2;
      while (isDigit(s.charCodeAt(j))) j++;
    }
  }
  return j;
}

/** A quoted string from the quote at `i`: its value, where it ends, and whether it was closed. */
function consumeString(s: string, i: number): [string, number, boolean] {
  const quote = s.charCodeAt(i);
  let value = '';
  let j = i + 1;
  while (j < s.length) {
    const code = s.charCodeAt(j);
    if (code === quote) return [value, j + 1, true];
    // A raw line break ends the string as a bad one.
    if (isNewline(code)) return [value, j, false];
    if (code === 0x5c) {
      if (j + 1 >= s.length) return [value, j + 1, false];
      const next = s.charCodeAt(j + 1);
      if (next === 0x0d && s.charCodeAt(j + 2) === 0x0a) j += 3;
      else if (isNewline(next)) j += 2;
      else {
        const [ch, after] = consumeEscape(s, j);
        value += ch;
        j = after;
      }
      continue;
    }
    value += s[j];
    j++;
  }
  return [value, j, false];
}

/** An unquoted url( ) body from `i` (after the whitespace): its value, where it ends, and whether it was read cleanly. */
function consumeUrl(s: string, i: number): [string, number, boolean] {
  let value = '';
  let j = i;
  while (j < s.length) {
    const code = s.charCodeAt(j);
    if (code === 0x29) return [value, j + 1, true];
    if (isWhitespace(code)) {
      while (j < s.length && isWhitespace(s.charCodeAt(j))) j++;
      if (j < s.length && s.charCodeAt(j) === 0x29) return [value, j + 1, true];
      break;
    }
    if (code === 0x22 || code === 0x27 || code === 0x28 || isNonPrintable(code)) break;
    if (code === 0x5c) {
      if (!validEscape(s, j)) break;
      const [ch, after] = consumeEscape(s, j);
      value += ch;
      j = after;
      continue;
    }
    value += s[j];
    j++;
  }
  // A bad url(): the browser skips to the closing parenthesis and loads
  // nothing. The rest is still collected, so a check can read what it named.
  while (j < s.length && s.charCodeAt(j) !== 0x29) {
    if (validEscape(s, j)) {
      const [ch, after] = consumeEscape(s, j);
      value += ch;
      j = after;
    } else {
      value += s[j];
      j++;
    }
  }
  return [value, Math.min(s.length, j + 1), false];
}

/** What a token of CSS Syntax 3 (section 4) is. */
type CssTokenType =
  | 'whitespace' | 'comment' | 'string' | 'url' | 'function' | 'ident' | 'at-keyword' | 'hash'
  | 'number' | 'cdo' | 'cdc' | 'open' | 'close' | 'delim' | 'eof';

/** One token as the browser's tokenizer reads it, from `start` to `end`. */
interface CssToken {
  type: CssTokenType;
  start: number;
  end: number;
  /**
   * A string's or a url token's value, a name (function, ident, at-keyword
   * or hash), or a number's unit ('%' for a percentage), escapes decoded.
   */
  value: string;
  /** False for a comment or string that isn't closed, and for a bad url. */
  closed: boolean;
  /** Where a number's digits end and its unit starts. */
  numberEnd: number;
}

/**
 * The token that starts at `i`, read as CSS Syntax 3 (4.3.1) reads it. The
 * one token step of both readers in this file: scanDeclarations and
 * cssReferences read CSS only through it (a function's end included), so
 * neither can know a token the other doesn't.
 */
function nextToken(s: string, i: number): CssToken {
  const token = (type: CssTokenType, end: number, value = '', closed = true, numberEnd = end): CssToken =>
    ({ type, start: i, end, value, closed, numberEnd });
  if (i >= s.length) return token('eof', i);
  const code = s.charCodeAt(i);
  if (code === 0x2f && s.charCodeAt(i + 1) === 0x2a) {
    const end = s.indexOf('*/', i + 2);
    return end < 0 ? token('comment', s.length, '', false) : token('comment', end + 2);
  }
  if (isWhitespace(code)) {
    let j = i + 1;
    while (j < s.length && isWhitespace(s.charCodeAt(j))) j++;
    return token('whitespace', j);
  }
  if (code === 0x22 || code === 0x27) {
    const [value, end, closed] = consumeString(s, i);
    return token('string', end, value, closed);
  }
  // A number with the name after it as its unit (`1url`): `-1` and `.5` are
  // numbers, so this comes before names and delimiters.
  if (startsNumber(s, i)) {
    const numberEnd = consumeNumber(s, i);
    let end = numberEnd;
    let unit = '';
    if (startsName(s, end)) [unit, end] = consumeName(s, end);
    else if (s.charCodeAt(end) === 0x25) {
      unit = '%';
      end++;
    }
    return token('number', end, unit, true, numberEnd);
  }
  if (code === 0x23 && (isNameChar(s.charCodeAt(i + 1)) || validEscape(s, i + 1))) {
    const [name, end] = consumeName(s, i + 1);
    return token('hash', end, name);
  }
  // `-->` and `<!--` are tokens of their own: the name after one starts
  // fresh (`<!--url(` is a url, not `--url(`).
  if (code === 0x2d && s.charCodeAt(i + 1) === 0x2d && s.charCodeAt(i + 2) === 0x3e) return token('cdc', i + 3);
  if (code === 0x3c && s.startsWith('!--', i + 1)) return token('cdo', i + 4);
  if (code === 0x40 && startsName(s, i + 1)) {
    const [name, end] = consumeName(s, i + 1);
    return token('at-keyword', end, name);
  }
  if (startsName(s, i)) {
    const [name, next] = consumeName(s, i);
    if (s.charCodeAt(next) !== 0x28) return token('ident', next, name);
    if (name.toLowerCase() === 'url') {
      // `url(` with no quote after its white space is a url token, read to
      // its `)`: a quote or `/*` in it is part of the address (4.3.6).
      let j = next + 1;
      while (j < s.length && isWhitespace(s.charCodeAt(j))) j++;
      const q = s.charCodeAt(j);
      if (q !== 0x22 && q !== 0x27) {
        const [value, end, clean] = consumeUrl(s, j);
        return token('url', end, value, clean);
      }
    }
    return token('function', next + 1, name);
  }
  if (code === 0x28 || code === 0x5b || code === 0x7b) return token('open', i + 1);
  if (code === 0x29 || code === 0x5d || code === 0x7d) return token('close', i + 1);
  return token('delim', i + 1);
}

/** The bracket that closes the one a function or `open` token opens. */
function closerOf(s: string, token: CssToken): number {
  if (token.type === 'function') return 0x29;
  const code = s.charCodeAt(token.start);
  return code === 0x28 ? 0x29 : code === 0x5b ? 0x5d : 0x7d;
}

interface Frame {
  name: string;
  closer: number;
}

function newScan(): DeclarationScan {
  return { text: '', property: '', incomplete: false, atRule: false, functions: [], urls: [], imageStrings: [], plain: '' };
}

/**
 * The text as the tokenizer gets it (CSS Syntax 3, 3.3): a NUL is read as
 * U+FFFD. Both are one code unit, so every position stays where it was.
 * Line breaks stay as written; the token step reads CR and form feed as
 * line breaks itself.
 */
function preprocessed(css: string): string {
  return css.includes('\u0000') ? css.split('\u0000').join('�') : css;
}

/** Where consumeString and consumeUrl end, without the value they collect. */
function endOfString(s: string, i: number): number {
  const quote = s.charCodeAt(i);
  let j = i + 1;
  while (j < s.length) {
    const code = s.charCodeAt(j);
    if (code === quote) return j + 1;
    if (isNewline(code)) return j;
    if (code !== 0x5c) j++;
    else if (validEscape(s, j)) j = consumeEscape(s, j)[1];
    else j += s.charCodeAt(j + 1) === 0x0d && s.charCodeAt(j + 2) === 0x0a ? 3 : 2;
  }
  return s.length;
}

function endOfUrl(s: string, i: number): number {
  let j = i;
  while (j < s.length) {
    const code = s.charCodeAt(j);
    if (code === 0x29) return j + 1;
    j = code === 0x5c && validEscape(s, j) ? consumeEscape(s, j)[1] : j + 1;
  }
  return s.length;
}

/**
 * Where the token at `i` ends when it is a bracket, white space, a name
 * without escapes or one of the common delimiters; -1 for every other token.
 * A function's `(` is a token of its own here. The same ends as nextToken's
 * otherwise.
 */
function endOfPlainToken(s: string, i: number): number {
  const code = s.charCodeAt(i);
  if (isNameStart(code)) {
    let j = i + 1;
    while (j < s.length && isNameChar(s.charCodeAt(j))) j++;
    const after = s.charCodeAt(j);
    if (after === 0x5c && validEscape(s, j)) return -1;
    if (after !== 0x28 || j !== i + 3 || s.slice(i, j).toLowerCase() !== 'url') return j;
    // As in nextToken: with a quote after its white space it is a function.
    let k = j + 1;
    while (k < s.length && isWhitespace(s.charCodeAt(k))) k++;
    const quote = s.charCodeAt(k);
    return quote === 0x22 || quote === 0x27 ? j : endOfUrl(s, k);
  }
  switch (code) {
    case 0x28: case 0x29: case 0x5b: case 0x5d: case 0x7b: case 0x7d:
    case 0x3a: case 0x3b: case 0x2c: case 0x3e: case 0x26: case 0x3d: case 0x2a:
      return i + 1;
    case 0x22: case 0x27:
      return endOfString(s, i);
    // Not the start of `<!--` or of a comment.
    case 0x3c:
      return s.charCodeAt(i + 1) === 0x21 ? -1 : i + 1;
    case 0x2f:
      return s.charCodeAt(i + 1) === 0x2a ? -1 : i + 1;
    default:
      return isWhitespace(code) ? i + 1 : -1;
  }
}

/**
 * Whether the CSS nests blocks and brackets of any kind more than `limit`
 * levels deep, as the browser's parser goes into them: only the bracket that
 * matches the open one closes it, and none counts in a string, a comment or
 * an unquoted url().
 */
export function cssNestsDeeperThan(css: string, limit: number): boolean {
  const s = preprocessed(css);
  const closers: number[] = [];
  let i = 0;
  while (i < s.length) {
    // Most tokens are told by a glance and need no token object: this is
    // asked of whole sheets.
    const next = endOfPlainToken(s, i);
    if (next >= 0) {
      const code = s.charCodeAt(i);
      if (code === 0x28 || code === 0x5b || code === 0x7b) {
        if (closers.push(code === 0x28 ? 0x29 : code === 0x5b ? 0x5d : 0x7d) > limit) return true;
      } else if (closers.length > 0 && closers[closers.length - 1] === code) {
        closers.pop();
      }
      i = next;
      continue;
    }
    const t = nextToken(s, i);
    i = t.end;
    if (t.type === 'function' || t.type === 'open') {
      if (closers.push(closerOf(s, t)) > limit) return true;
    } else if (t.type === 'close' && closers.length > 0 && closers[closers.length - 1] === s.charCodeAt(t.start)) {
      closers.pop();
    }
  }
  return false;
}

/**
 * The declarations of a style attribute, split where the browser splits
 * them (CSS Syntax 3, consume a list of declarations): at a `;` outside
 * brackets, and after an at-rule's `{}` block, which ends the at-rule so
 * that the next declaration starts right after it. Anything else that
 * doesn't start with a name runs to the next `;`, as the browser throws it
 * away up to there.
 */
export function scanDeclarations(style: string): DeclarationScan[] {
  const s = preprocessed(style);
  const out: DeclarationScan[] = [];
  let scan = newScan();
  let start = 0;
  let stack: Frame[] = [];
  let imageDepth = 0;
  let urlDepth = 0;
  // The first name of a declaration, its property once a `:` follows it.
  let firstName: string | null = null;
  let sawToken = false;
  // The declaration starts with an at-keyword: an at-rule, which a block ends.
  let atRuleStart = false;
  let plain = '';

  const finish = (end: number) => {
    if (stack.length > 0) scan.incomplete = true;
    scan.text = style.slice(start, end);
    scan.plain = plain;
    out.push(scan);
    scan = newScan();
    stack = [];
    imageDepth = 0;
    urlDepth = 0;
    firstName = null;
    sawToken = false;
    atRuleStart = false;
    plain = '';
  };

  let i = 0;
  while (i < s.length) {
    const t = nextToken(s, i);
    i = t.end;
    switch (t.type) {
      case 'comment':
        if (!t.closed) scan.incomplete = true;
        continue;
      case 'whitespace':
        plain += ' '.repeat(t.end - t.start);
        continue;
      case 'string':
        if (!t.closed) scan.incomplete = true;
        if (urlDepth > 0) scan.urls.push(t.value);
        if (imageDepth > 0) scan.imageStrings.push(t.value);
        plain += '""';
        break;
      // Neither a number with a unit (`1url`) nor a hash (`#url`) is a
      // function: a `(` after one opens a plain block.
      case 'number':
        plain += s.slice(t.start, t.numberEnd) + t.value;
        break;
      case 'hash':
        plain += `#${t.value}`;
        break;
      // A declaration that opens with `-->` or `<!--` has no property.
      case 'cdo':
      case 'cdc':
        plain += ' ';
        break;
      case 'url':
        scan.functions.push('url');
        if (!t.closed) scan.incomplete = true;
        scan.urls.push(t.value);
        plain += 'url()';
        break;
      case 'function': {
        const lower = t.value.toLowerCase();
        scan.functions.push(lower);
        stack.push({ name: lower, closer: 0x29 });
        if (IMAGE_FUNCTIONS.has(lower)) imageDepth++;
        if (lower === 'url' || lower === 'src') urlDepth++;
        plain += `${lower}(`;
        break;
      }
      case 'ident':
        if (!sawToken) firstName = t.value;
        plain += t.value;
        break;
      case 'at-keyword':
        if (!sawToken) atRuleStart = true;
        scan.atRule = true;
        plain += `@${t.value}`;
        break;
      case 'open':
        stack.push({ name: '', closer: closerOf(s, t) });
        plain += s[t.start];
        break;
      case 'close': {
        // Only the bracket that matches the open one closes it; another is
        // a stray token the browser keeps inside, as an error.
        const frame = stack[stack.length - 1];
        if (!frame || frame.closer !== s.charCodeAt(t.start)) scan.incomplete = true;
        else {
          stack.pop();
          if (IMAGE_FUNCTIONS.has(frame.name)) imageDepth--;
          if (frame.name === 'url' || frame.name === 'src') urlDepth--;
          if (atRuleStart && frame.closer === 0x7d && stack.length === 0) {
            plain += s[t.start];
            finish(t.end);
            start = t.end;
            continue;
          }
        }
        plain += s[t.start];
        break;
      }
      case 'delim': {
        const code = s.charCodeAt(t.start);
        if (code === 0x3b && stack.length === 0) {
          finish(t.start);
          start = t.end;
          continue;
        }
        if (code === 0x3a && stack.length === 0 && firstName !== null && !scan.property) {
          scan.property = firstName.toLowerCase();
        }
        plain += s[t.start];
        break;
      }
      default:
        continue;
    }
    sawToken = true;
  }
  finish(s.length);
  return out;
}

/**
 * Takes every declaration `drop` says yes to out of the element's style
 * attribute, and the attribute itself when nothing is left. A style with
 * nothing to drop stays exactly as written; the rest of one that loses a
 * declaration stays as written too, joined with `;`.
 */
export function dropStyleDeclarations(node: Element, drop: (declaration: DeclarationScan) => boolean): void {
  const style = node.getAttribute('style');
  if (!style) return;
  const parts = scanDeclarations(style);
  const kept = parts.filter((part) => !drop(part));
  if (kept.length === parts.length) return;
  const next = kept.map((part) => part.text).join(';');
  if (next.trim()) node.setAttribute('style', next);
  else node.removeAttribute('style');
}

/** Where something is written in the CSS text. */
export interface CssSpan {
  start: number;
  end: number;
}

/**
 * Something in CSS that makes the browser load an address:
 * - `url`: a url token, or the url() or src() function with a string; the
 *   span is the whole function.
 * - `import`: an @import with a string or a url(); the span is the whole
 *   statement from `@` through its `;`, `address` the string or url().
 * - `image`: a string that is an argument of an image function
 *   (image-set(), image(), cross-fade() and their -webkit- forms), which
 *   the browser may load like a url(); the span is the string with its
 *   quotes.
 * - `opaque`: an image function, url() or src() whose arguments the reader
 *   doesn't know (IMAGE_GRAMMAR): var(), if(), a custom function or anything
 *   else may give it an address when the style is applied, so no pass can
 *   judge it where it is written. The span is the outermost such function,
 *   `replacement` what takes its place.
 */
export interface CssReference extends CssSpan {
  kind: 'url' | 'import' | 'image' | 'opaque';
  /** The quote the address was written in, or '' for an unquoted url(). */
  quote: string;
  /** The address as the browser reads it: escapes decoded, CSS white space around an unquoted one taken off. */
  value: string;
  /** An import names its sheet with a string or a url(). */
  form?: 'string' | 'url';
  /**
   * An import stands where a statement starts, so the whole statement can
   * go. Elsewhere only its address is emptied: cutting text out of another
   * rule's prelude could hand that rule what follows.
   */
  atStart?: boolean;
  /** An import whose prelude holds something besides supports() and a media query (a layer too): every pass drops it. */
  unknownPrelude?: boolean;
  /** Where an import's string or url() is written. */
  address?: CssSpan;
  /** The outermost image function the reference is written in, if any. */
  imageFunction?: CssSpan;
  /** What an opaque reference's function is replaced by: `none` for an image, `url()` for url() and src(). */
  replacement?: string;
}

/** The first token from `i` that isn't white space or a comment. */
function nextSignificantToken(s: string, i: number): CssToken {
  let t = nextToken(s, i);
  while (t.type === 'whitespace' || t.type === 'comment') t = nextToken(s, t.end);
  return t;
}

/**
 * What the reader knows inside an image function, a url() and an @import's
 * prelude. Anything else there makes the image function or url() opaque, or
 * the import dropped, so CSS the reader doesn't know fails closed.
 *
 * - `image`: an image function's own arguments (CSS Images 4: image-set(),
 *   image(), cross-fade() and their -webkit- forms): a string (judged as an
 *   address), a url() or src() with a string (judged), another image
 *   function, a gradient, a colour, calc() and the like, type(), a number,
 *   resolution or percentage, a keyword, commas.
 * - `paint`: gradients and colours (CSS Images 3, CSS Color 4 and 5):
 *   numbers, angles, percentages, colours and their keywords, calc() and
 *   the like, `/` and commas. None takes a string or an address.
 * - `math`: calc(), min(), max(), clamp(): numbers and operators.
 * - `type`: type()'s string names a MIME type, not an address.
 * - `url`: after a url()'s or src()'s string, its modifiers (CSS Values 4:
 *   crossorigin(), integrity()), which hold keywords and strings that are
 *   no addresses.
 * - `query`: an @import's supports() and media query blocks: a condition,
 *   which loads nothing (a url() in it is judged as any other). An import
 *   into a layer (`layer`, `layer()`) is dropped: it could put its rules
 *   into the frame's policy layer, and no import loads in the frame anyway.
 */
type Grammar = 'image' | 'paint' | 'math' | 'type' | 'url' | 'modifier' | 'query';

const GRADIENTS = new Set(['linear-gradient', 'radial-gradient', 'conic-gradient', 'repeating-linear-gradient', 'repeating-radial-gradient', 'repeating-conic-gradient']
  .flatMap((name) => [name, `-webkit-${name}`, `-moz-${name}`, `-o-${name}`]).concat(['-webkit-gradient']));
// light-dark() takes images too in newer CSS; here its arguments are read as
// colours, so a string or url() in it still makes the image function opaque.
const COLOURS = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color', 'color-mix', 'contrast-color', 'light-dark']);
const MATH = new Set(['calc', '-webkit-calc', '-moz-calc', 'min', 'max', 'clamp']);
/** -webkit-gradient()'s colour stops. */
const WEBKIT_STOPS = new Set(['from', 'to', 'color-stop']);
// Not referrerpolicy(): once a browser supports it, `unsafe-url` would send a
// remote host the page's whole address.
const MODIFIERS = new Set(['crossorigin', 'integrity']);

/**
 * Keywords of those grammars: the named colours, gradient directions,
 * shapes and sizes, colour spaces and hue interpolation, relative colour
 * channels, image()'s direction and math constants. A word can't carry an
 * address; an unknown one is still taken as CSS the reader doesn't know.
 */
const KEYWORDS = new Set([
  'transparent', 'currentcolor', 'none', 'to', 'at', 'left', 'right', 'top', 'bottom', 'center', 'circle', 'ellipse',
  'closest-side', 'closest-corner', 'farthest-side', 'farthest-corner', 'contain', 'cover', 'from', 'in', 'linear', 'radial',
  'srgb', 'srgb-linear', 'display-p3', 'display-p3-linear', 'a98-rgb', 'prophoto-rgb', 'rec2020', 'lab', 'oklab', 'xyz', 'xyz-d50', 'xyz-d65',
  'hsl', 'hwb', 'lch', 'oklch', 'shorter', 'longer', 'increasing', 'decreasing', 'hue',
  'r', 'g', 'b', 'h', 's', 'l', 'w', 'a', 'c', 'x', 'y', 'z', 'alpha', 'ltr', 'rtl', 'e', 'pi', 'infinity', '-infinity', 'nan',
  'aliceblue', 'antiquewhite', 'aqua', 'aquamarine', 'azure', 'beige', 'bisque', 'black', 'blanchedalmond', 'blue', 'blueviolet',
  'brown', 'burlywood', 'cadetblue', 'chartreuse', 'chocolate', 'coral', 'cornflowerblue', 'cornsilk', 'crimson', 'cyan',
  'darkblue', 'darkcyan', 'darkgoldenrod', 'darkgray', 'darkgreen', 'darkgrey', 'darkkhaki', 'darkmagenta', 'darkolivegreen',
  'darkorange', 'darkorchid', 'darkred', 'darksalmon', 'darkseagreen', 'darkslateblue', 'darkslategray', 'darkslategrey',
  'darkturquoise', 'darkviolet', 'deeppink', 'deepskyblue', 'dimgray', 'dimgrey', 'dodgerblue', 'firebrick', 'floralwhite',
  'forestgreen', 'fuchsia', 'gainsboro', 'ghostwhite', 'gold', 'goldenrod', 'gray', 'green', 'greenyellow', 'grey', 'honeydew',
  'hotpink', 'indianred', 'indigo', 'ivory', 'khaki', 'lavender', 'lavenderblush', 'lawngreen', 'lemonchiffon', 'lightblue',
  'lightcoral', 'lightcyan', 'lightgoldenrodyellow', 'lightgray', 'lightgreen', 'lightgrey', 'lightpink', 'lightsalmon',
  'lightseagreen', 'lightskyblue', 'lightslategray', 'lightslategrey', 'lightsteelblue', 'lightyellow', 'lime', 'limegreen',
  'linen', 'magenta', 'maroon', 'mediumaquamarine', 'mediumblue', 'mediumorchid', 'mediumpurple', 'mediumseagreen',
  'mediumslateblue', 'mediumspringgreen', 'mediumturquoise', 'mediumvioletred', 'midnightblue', 'mintcream', 'mistyrose',
  'moccasin', 'navajowhite', 'navy', 'oldlace', 'olive', 'olivedrab', 'orange', 'orangered', 'orchid', 'palegoldenrod',
  'palegreen', 'paleturquoise', 'palevioletred', 'papayawhip', 'peachpuff', 'peru', 'pink', 'plum', 'powderblue', 'purple',
  'rebeccapurple', 'red', 'rosybrown', 'royalblue', 'saddlebrown', 'salmon', 'sandybrown', 'seagreen', 'seashell', 'sienna',
  'silver', 'skyblue', 'slateblue', 'slategray', 'slategrey', 'snow', 'springgreen', 'steelblue', 'tan', 'teal', 'thistle',
  'tomato', 'turquoise', 'violet', 'wheat', 'white', 'whitesmoke', 'yellow', 'yellowgreen',
  // System colours (CSS Color 4, with the deprecated ones browsers still map) and WebKit's.
  'accentcolor', 'accentcolortext', 'activetext', 'buttonborder', 'buttonface', 'buttontext', 'canvas', 'canvastext', 'field',
  'fieldtext', 'graytext', 'highlight', 'highlighttext', 'linktext', 'mark', 'marktext', 'selecteditem', 'selecteditemtext',
  'visitedtext', 'activeborder', 'activecaption', 'appworkspace', 'background', 'buttonhighlight', 'buttonshadow', 'captiontext',
  'inactiveborder', 'inactivecaption', 'inactivecaptiontext', 'infobackground', 'infotext', 'menu', 'menutext', 'scrollbar',
  'threeddarkshadow', 'threedface', 'threedhighlight', 'threedlightshadow', 'threedshadow', 'window', 'windowframe', 'windowtext',
  '-webkit-link', '-webkit-text', '-webkit-activelink', '-webkit-focus-ring-color',
]);

/** The grammar of a function opened inside `parent`, or null when the reader doesn't know it there. */
function childGrammar(parent: Grammar, name: string): Grammar | null {
  switch (parent) {
    case 'image':
      if (IMAGE_FUNCTIONS.has(name)) return 'image';
      if (GRADIENTS.has(name) || COLOURS.has(name)) return 'paint';
      if (MATH.has(name)) return 'math';
      return name === 'type' ? 'type' : null;
    case 'paint':
      if (COLOURS.has(name) || WEBKIT_STOPS.has(name)) return 'paint';
      return MATH.has(name) ? 'math' : null;
    case 'math':
      return MATH.has(name) ? 'math' : null;
    case 'url':
      return MODIFIERS.has(name) ? 'modifier' : null;
    case 'query':
      return 'query';
    default:
      return null;
  }
}

/** Whether a token other than a function, a bracket or a url() stands where `grammar` allows it. */
function allows(grammar: Grammar, s: string, t: CssToken): boolean {
  if (t.type === 'whitespace' || t.type === 'comment') return true;
  const delim = t.type === 'delim' ? s[t.start] : '';
  switch (grammar) {
    case 'image':
      return t.type === 'string' || t.type === 'number' || t.type === 'hash' || delim === ','
        || (t.type === 'ident' && KEYWORDS.has(t.value.toLowerCase()));
    case 'paint':
    case 'math':
      return t.type === 'number' || (grammar === 'paint' && t.type === 'hash') || ',/+-*'.includes(delim || '?')
        || (t.type === 'ident' && KEYWORDS.has(t.value.toLowerCase()));
    case 'type':
      return t.type === 'string';
    case 'modifier':
      return t.type === 'ident' || t.type === 'string';
    case 'query':
      return t.type !== 'at-keyword' && t.type !== 'cdo' && t.type !== 'cdc' && !(delim === ';');
    default:
      return false;
  }
}

/** What a frame's contents may hold, and who is told when they hold something else. */
interface Check {
  grammar: Grammar;
  trip: () => void;
}

/** The outermost open image function, and its opaque reference once one is found. */
interface Loader {
  span: CssSpan;
  opaque: CssReference | null;
}

/** An open block or function, as cssReferences reads it. */
interface RefFrame {
  closer: number;
  /** The image function this frame opens, when it is the outermost one. */
  loader: Loader | null;
  /** The url(), src() or opaque reference this frame is the function of. */
  ref: CssReference | null;
  /** What the frame may hold, when the reader checks it (inside an image function, a url() or an import's prelude). */
  check: Check | null;
  /**
   * Whether the next token inside starts a statement: in a `{}` block after
   * its `{`, a `;` or an inner block; never inside a function or `()`/`[]`.
   */
  statementStart: boolean;
}

/** Whether statements stand in a frame: the text itself and `{}` blocks. */
const startsStatements = (frame: RefFrame) => frame.closer === 0 || frame.closer === 0x7d;

/** A string, an unquoted url() or a comment in CSS, with its value as the browser reads it (none for a comment). */
interface CssPiece extends CssSpan {
  type: 'string' | 'url' | 'comment';
  value: string;
}

/**
 * Every string, unquoted url() and comment in a style attribute or a sheet,
 * as the browser tokenizes `css`. An address in CSS is always one of the
 * first two, wherever it is handed on to (a custom property, an image
 * function): nothing puts one together out of pieces.
 */
export function cssPieces(css: string): CssPiece[] {
  const s = preprocessed(css);
  const out: CssPiece[] = [];
  for (let i = 0; i < s.length;) {
    const t = nextToken(s, i);
    if (t.type === 'string' || t.type === 'url' || t.type === 'comment') out.push({ type: t.type, start: t.start, end: t.end, value: t.value });
    i = t.end;
  }
  return out;
}

/** Where each at-keyword named `name` (ignoring case, escapes read) is written, as the browser tokenizes `css`. */
export function atKeywordSpans(css: string, name: string): CssSpan[] {
  const s = preprocessed(css);
  const out: CssSpan[] = [];
  for (let i = 0; i < s.length;) {
    const t = nextToken(s, i);
    if (t.type === 'at-keyword' && t.value.toLowerCase() === name) out.push({ start: t.start, end: t.end });
    i = t.end;
  }
  return out;
}

/**
 * Every url(), @import, image function string and opaque image function in
 * a style attribute or a sheet, read token by token as CSS Syntax 3 reads it
 * (nextToken), in one pass. A `url(` inside a comment, a string or a url
 * token, or one that continues a name (`myurl(`, `#url(`, `1url(`), is no
 * url(); one inside a url() function is read as any other. Every @import
 * with an address is reported, with whether it stands where a statement
 * starts; such a statement ends at the next `;` outside brackets, at the
 * end of a block that follows it, at the end of the block it is in, or at
 * the end of the text, where the browser ends the at-rule. Inside an image
 * function, a url() and an import's prelude only what the grammars above
 * allow passes.
 */
export function cssReferences(css: string): CssReference[] {
  const s = preprocessed(css);
  const out: CssReference[] = [];
  // Imports whose statement hasn't ended yet, with the bracket depth they
  // stand at. A closing bracket settles the deeper ones, so the stack is
  // ordered by depth and is settled from the top: each import is settled once.
  const pending: Array<{ ref: CssReference; depth: number }> = [];
  // The import written with url() that waits for its url() to be read.
  let awaitingUrl: CssReference | null = null;
  // The import at a statement start whose prelude is being read, at its depth.
  let prelude: { ref: CssReference; depth: number; check: Check } | null = null;
  // The text itself is a statement context; each open bracket or function is a frame.
  const top: RefFrame = { closer: 0, loader: null, ref: null, check: null, statementStart: true };
  const frames: RefFrame[] = [];
  const current = () => frames[frames.length - 1] ?? top;
  // The outermost image function that is open.
  let loader: Loader | null = null;
  const settle = (end: number, atDepth: number) => {
    while (pending.length > 0 && pending[pending.length - 1].depth >= atDepth) {
      const { ref } = pending.pop()!;
      ref.end = end;
      if (prelude?.ref === ref) prelude = null;
    }
  };
  const report = (ref: CssReference) => {
    if (loader) ref.imageFunction = loader.span;
    out.push(ref);
    if (ref.kind === 'url' && awaitingUrl) {
      awaitingUrl.value = ref.value;
      awaitingUrl.address = ref;
      awaitingUrl = null;
    }
  };
  const open = (frame: Omit<RefFrame, 'statementStart'>, block: boolean) => {
    current().statementStart = false;
    frames.push({ ...frame, statementStart: block });
  };
  const opaqueImage = (found: Loader) => () => {
    if (found.opaque) return;
    found.opaque = { kind: 'opaque', start: found.span.start, end: found.span.end, quote: '', value: '', replacement: 'none' };
    out.push(found.opaque);
  };
  const opaqueUrl = (ref: CssReference) => () => {
    ref.kind = 'opaque';
    ref.replacement = 'url()';
  };
  /** The check of the frame a token stands in: its own, or the import prelude's at its depth. */
  const checkHere = (): Check | null => current().check ?? (prelude && frames.length === prelude.depth ? prelude.check : null);

  let i = 0;
  while (i < s.length) {
    const t = nextToken(s, i);
    i = t.end;
    const check = checkHere();
    const atPrelude = !current().check && check !== null;
    switch (t.type) {
      // Nothing that starts or continues a statement.
      case 'whitespace':
      case 'comment':
        break;
      case 'cdo':
      case 'cdc':
        if (check) check.trip();
        break;
      case 'at-keyword': {
        if (check) check.trip();
        const atStart = current().statementStart;
        current().statementStart = false;
        if (t.value.toLowerCase() !== 'import') break;
        // The address: white space and comments may come first.
        const address = nextSignificantToken(s, t.end);
        let ref: CssReference | null = null;
        if (address.type === 'string') {
          ref = {
            kind: 'import', form: 'string', atStart, start: t.start, end: address.end,
            quote: s[address.start], value: address.value, address: { start: address.start, end: address.end },
          };
          report(ref);
          i = address.end;
        } else if (address.type === 'url' || (address.type === 'function' && address.value.toLowerCase() === 'url')) {
          ref = { kind: 'import', form: 'url', atStart, start: t.start, end: s.length, quote: '', value: '' };
          report(ref);
          awaitingUrl = ref;
          // The url() itself is read on as any other.
          i = address.start;
        }
        if (ref && atStart) {
          pending.push({ ref, depth: frames.length });
          const dropped = ref;
          prelude = { ref, depth: frames.length, check: { grammar: 'query', trip: () => { dropped.unknownPrelude = true; } } };
        }
        break;
      }
      case 'url':
        current().statementStart = false;
        // In a prelude only the import's own address.
        if (atPrelude && awaitingUrl !== prelude?.ref) check!.trip();
        else if (check && check.grammar !== 'image' && check.grammar !== 'query') check.trip();
        report({ kind: 'url', start: t.start, end: t.end, quote: '', value: t.value });
        break;
      case 'function': {
        const lower = t.value.toLowerCase();
        let ref: CssReference | null = null;
        let inner: Check | null = null;
        if (lower === 'url' || lower === 'src') {
          const arg = nextSignificantToken(s, t.end);
          if (arg.type === 'string') {
            let value = arg.value;
            // A line break makes it a bad string, which loads nothing; what
            // follows up to the quote or the bracket is still judged with it.
            if (arg.end < s.length && isNewline(s.charCodeAt(arg.end))) {
              const q = s.charCodeAt(arg.start);
              let k = arg.end;
              while (k < s.length && s.charCodeAt(k) !== q && s.charCodeAt(k) !== 0x29) k++;
              value += s.slice(arg.end, k);
            }
            // It ends where its frame closes, or at the end of the text.
            ref = { kind: 'url', start: t.start, end: s.length, quote: s[arg.start], value };
            const isAddress = atPrelude && awaitingUrl === prelude?.ref;
            report(ref);
            if (atPrelude && !isAddress) check!.trip();
            else if (check && !atPrelude && check.grammar !== 'image' && check.grammar !== 'query') check.trip();
            // Its modifiers: told to the image function around it, else to the url() itself.
            inner = { grammar: 'url', trip: check && check.grammar === 'image' ? check.trip : opaqueUrl(ref) };
            // Its own string is read; what follows it is read on as any other.
            i = arg.end;
          } else {
            // src() takes a string, never anything else; url( without one is a url token.
            ref = { kind: 'opaque', start: t.start, end: s.length, quote: '', value: '', replacement: 'url()' };
            if (check) check.trip();
            if (check?.grammar !== 'image') out.push(ref);
          }
          open({ closer: 0x29, loader: null, ref, check: inner }, false);
          break;
        }
        if (IMAGE_FUNCTIONS.has(lower) && !(check && check.grammar === 'image')) {
          if (check) check.trip();
          // The outermost image function: what it holds is checked from here.
          const opened: Loader = { span: { start: t.start, end: s.length }, opaque: null };
          const outer = !loader;
          if (outer) loader = opened;
          open({ closer: 0x29, loader: outer ? opened : null, ref: null, check: { grammar: 'image', trip: opaqueImage(outer ? opened : loader!) } }, false);
          break;
        }
        if (check) {
          const grammar = atPrelude ? (lower === 'supports' ? 'query' : null) : childGrammar(check.grammar, lower);
          if (!grammar) check.trip();
          open({ closer: 0x29, loader: null, ref: null, check: grammar ? { grammar, trip: check.trip } : null }, false);
          break;
        }
        open({ closer: 0x29, loader: null, ref: null, check: null }, false);
        break;
      }
      case 'open': {
        // A media feature's `()` in an import's prelude, a bracket in calc(); nowhere else in a checked frame.
        const isBlock = s.charCodeAt(t.start) === 0x7b;
        let inner: Check | null = null;
        if (check) {
          // calc()'s brackets too.
          if ((check.grammar === 'query' || check.grammar === 'math') && s.charCodeAt(t.start) === 0x28) inner = check;
          else if (check.grammar === 'query' && !isBlock) inner = check;
          else check.trip();
        }
        open({ closer: closerOf(s, t), loader: null, ref: null, check: inner }, isBlock);
        break;
      }
      case 'close': {
        // Only the matching bracket closes a block or function; another is a
        // stray token inside it.
        const frame = frames[frames.length - 1];
        if (!frame || frame.closer !== s.charCodeAt(t.start)) {
          if (check) check.trip();
          current().statementStart = false;
          break;
        }
        // A block that ends ends the statements inside it.
        settle(t.start, frames.length);
        frames.pop();
        if (frame.ref) frame.ref.end = t.end;
        if (frame.loader) {
          frame.loader.span.end = t.end;
          if (frame.loader.opaque) frame.loader.opaque.end = t.end;
          loader = null;
        }
        if (frame.closer === 0x7d) {
          // A `{}` block ends the rule or at-rule it belongs to.
          settle(t.end, frames.length);
          current().statementStart = startsStatements(current());
        }
        break;
      }
      case 'string':
        current().statementStart = false;
        // In a prelude the address was read already: another string is unknown there.
        if (check && (atPrelude || !allows(check.grammar, s, t))) check.trip();
        // Only the image function's own arguments: a string in type() or a
        // modifier names no picture.
        if (check?.grammar === 'image' && !atPrelude) report({ kind: 'image', start: t.start, end: t.end, quote: s[t.start], value: t.value });
        break;
      case 'delim':
        if (s.charCodeAt(t.start) === 0x3b) {
          if (check && !atPrelude) check.trip();
          settle(t.end, frames.length);
          current().statementStart = startsStatements(current());
        } else {
          if (check && !(atPrelude ? ',:<>=/.'.includes(s[t.start]) : allows(check.grammar, s, t))) check.trip();
          current().statementStart = false;
        }
        break;
      default:
        // An ident, a number or a hash.
        if (check && !(atPrelude ? t.type !== 'hash' && !(t.type === 'ident' && t.value.toLowerCase() === 'layer') : allows(check.grammar, s, t))) check.trip();
        current().statementStart = false;
        break;
    }
  }
  settle(s.length, 0);
  return out;
}
