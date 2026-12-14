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

/** The declarations of a style attribute, split where the browser splits them. */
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
 * - `opaque`: an image function or a src() that holds var(), env() or
 *   attr(): the browser puts its address together when it applies the
 *   style, so no pass can judge it where it is written. The span is the
 *   outermost such function, `replacement` what takes its place.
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
  /** Where an import's string or url() is written. */
  address?: CssSpan;
  /** The outermost image function the reference is written in, if any. */
  imageFunction?: CssSpan;
  /** What an opaque reference's function is replaced by: `none` for an image, `url()` for src(). */
  replacement?: string;
}

/** The first token from `i` that isn't white space or a comment. */
function nextSignificantToken(s: string, i: number): CssToken {
  let t = nextToken(s, i);
  while (t.type === 'whitespace' || t.type === 'comment') t = nextToken(s, t.end);
  return t;
}

/** Functions that put a value together when the style is applied. */
const SUBSTITUTIONS = new Set(['var', 'env', 'attr']);

/** The outermost open image function or src(), and its opaque reference once one is found. */
interface Loader {
  span: CssSpan;
  replacement: string;
  opaque: CssReference | null;
}

/** An open block or function, as cssReferences reads it. */
interface RefFrame {
  closer: number;
  /** The image function or src() this frame opens, when it is the outermost one. */
  loader: Loader | null;
  /** The image function this frame opens, when it is the outermost one. */
  outerImage: CssSpan | null;
  /** Whether this frame is an image function, whose own strings are addresses. */
  image: boolean;
  /** The url() or src() reference this frame is the function of. */
  ref: CssReference | null;
  /**
   * Whether the next token inside starts a statement: in a `{}` block after
   * its `{`, a `;` or an inner block; never inside a function or `()`/`[]`.
   */
  statementStart: boolean;
}

/** Whether statements stand in a frame: the text itself and `{}` blocks. */
const startsStatements = (frame: RefFrame) => frame.closer === 0 || frame.closer === 0x7d;

/**
 * Every url(), @import, image function string and opaque image function in
 * a style attribute or a sheet, read token by token as CSS Syntax 3 reads it
 * (nextToken), in one pass. A `url(` inside a comment, a string or a url
 * token, or one that continues a name (`myurl(`, `#url(`, `1url(`), is no
 * url(); one inside a url() function is read as any other. Every @import
 * with an address is reported, with whether it stands where a statement
 * starts; such a statement ends at the next `;` outside brackets, at the
 * end of a block that follows it, at the end of the block it is in, or at
 * the end of the text, where the browser ends the at-rule.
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
  // The text itself is a statement context; each open bracket or function is a frame.
  const top: RefFrame = { closer: 0, loader: null, outerImage: null, image: false, ref: null, statementStart: true };
  const frames: RefFrame[] = [];
  const current = () => frames[frames.length - 1] ?? top;
  // The outermost image function, and the outermost image function or src(), that are open.
  let image: CssSpan | null = null;
  let loader: Loader | null = null;
  const settle = (end: number, atDepth: number) => {
    while (pending.length > 0 && pending[pending.length - 1].depth >= atDepth) pending.pop()!.ref.end = end;
  };
  const report = (ref: CssReference) => {
    if (image) ref.imageFunction = image;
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

  let i = 0;
  while (i < s.length) {
    const t = nextToken(s, i);
    i = t.end;
    switch (t.type) {
      // Nothing that starts or continues a statement.
      case 'whitespace':
      case 'comment':
      case 'cdo':
      case 'cdc':
        break;
      case 'at-keyword': {
        const atStart = current().statementStart;
        current().statementStart = false;
        if (t.value.toLowerCase() !== 'import') break;
        // The address: white space and comments may come first.
        const address = nextSignificantToken(s, t.end);
        if (address.type === 'string') {
          const ref: CssReference = {
            kind: 'import', form: 'string', atStart, start: t.start, end: address.end,
            quote: s[address.start], value: address.value, address: { start: address.start, end: address.end },
          };
          report(ref);
          if (atStart) pending.push({ ref, depth: frames.length });
          i = address.end;
        } else if (address.type === 'url' || (address.type === 'function' && address.value.toLowerCase() === 'url')) {
          const ref: CssReference = { kind: 'import', form: 'url', atStart, start: t.start, end: s.length, quote: '', value: '' };
          report(ref);
          if (atStart) pending.push({ ref, depth: frames.length });
          awaitingUrl = ref;
          // The url() itself is read on as any other.
          i = address.start;
        }
        break;
      }
      case 'url':
        current().statementStart = false;
        report({ kind: 'url', start: t.start, end: t.end, quote: '', value: t.value });
        break;
      case 'function': {
        const lower = t.value.toLowerCase();
        let ref: CssReference | null = null;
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
            report(ref);
            // Its own string is read; what follows it is read on as any other.
            i = arg.end;
          }
        }
        if (SUBSTITUTIONS.has(lower) && loader && !loader.opaque) {
          // It ends where the function closes, or at the end of the text.
          loader.opaque = { kind: 'opaque', start: loader.span.start, end: s.length, quote: '', value: '', replacement: loader.replacement };
          out.push(loader.opaque);
        }
        const isImage = IMAGE_FUNCTIONS.has(lower);
        let opened: Loader | null = null;
        if (!loader && (isImage || (lower === 'src' && !ref))) {
          opened = loader = { span: { start: t.start, end: s.length }, replacement: isImage ? 'none' : 'url()', opaque: null };
        }
        let outerImage: CssSpan | null = null;
        if (!image && isImage) outerImage = image = opened ? opened.span : { start: t.start, end: s.length };
        open({ closer: 0x29, loader: opened, outerImage, image: isImage, ref }, false);
        break;
      }
      case 'open':
        open({ closer: closerOf(s, t), loader: null, outerImage: null, image: false, ref: null }, s.charCodeAt(t.start) === 0x7b);
        break;
      case 'close': {
        // Only the matching bracket closes a block or function; another is a
        // stray token inside it.
        const frame = frames[frames.length - 1];
        if (!frame || frame.closer !== s.charCodeAt(t.start)) {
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
        if (frame.outerImage) {
          frame.outerImage.end = t.end;
          image = null;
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
        // Only the image function's own arguments: a string in type() or
        // another function inside it names no picture.
        if (current().image) report({ kind: 'image', start: t.start, end: t.end, quote: s[t.start], value: t.value });
        break;
      case 'delim':
        if (s.charCodeAt(t.start) === 0x3b) {
          settle(t.end, frames.length);
          current().statementStart = startsStatements(current());
        } else {
          current().statementStart = false;
        }
        break;
      default:
        current().statementStart = false;
        break;
    }
  }
  settle(s.length, 0);
  return out;
}
