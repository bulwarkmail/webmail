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

interface Frame {
  name: string;
}

function newScan(): DeclarationScan {
  return { text: '', property: '', incomplete: false, atRule: false, functions: [], urls: [], imageStrings: [], plain: '' };
}

/** The declarations of a style attribute, split where the browser splits them. */
export function scanDeclarations(style: string): DeclarationScan[] {
  const s = style;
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
    scan.text = s.slice(start, end);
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
  const open = (name: string) => {
    stack.push({ name });
    if (IMAGE_FUNCTIONS.has(name)) imageDepth++;
    if (name === 'url' || name === 'src') urlDepth++;
  };

  let i = 0;
  while (i < s.length) {
    const code = s.charCodeAt(i);
    if (code === 0x2f && s.charCodeAt(i + 1) === 0x2a) {
      const end = s.indexOf('*/', i + 2);
      if (end < 0) {
        scan.incomplete = true;
        i = s.length;
      } else {
        i = end + 2;
      }
      continue;
    }
    if (isWhitespace(code)) {
      plain += ' ';
      i++;
      continue;
    }
    if (code === 0x22 || code === 0x27) {
      const [value, next, closed] = consumeString(s, i);
      if (!closed) scan.incomplete = true;
      if (urlDepth > 0) scan.urls.push(value);
      if (imageDepth > 0) scan.imageStrings.push(value);
      plain += '""';
      sawToken = true;
      i = next;
      continue;
    }
    // A number with the name after it as its unit (`1url`), or a hash
    // (`#url`): neither is a function, and a `(` after it opens a plain block,
    // as the browser reads it. Checked before names, as `-1` is a number.
    if (startsNumber(s, i)) {
      const numberEnd = consumeNumber(s, i);
      let end = numberEnd;
      let unit = '';
      if (startsName(s, end)) [unit, end] = consumeName(s, end);
      else if (s.charCodeAt(end) === 0x25) end++;
      plain += s.slice(i, numberEnd) + (unit || s.slice(numberEnd, end));
      sawToken = true;
      i = end;
      continue;
    }
    if (code === 0x23 && (isNameChar(s.charCodeAt(i + 1)) || validEscape(s, i + 1))) {
      const [name, next] = consumeName(s, i + 1);
      plain += `#${name}`;
      sawToken = true;
      i = next;
      continue;
    }
    // `-->` and `<!--` are tokens of their own: the name after one starts
    // fresh (`<!--url(` is a url, not `--url(`), and a declaration that opens
    // with one has no property.
    if (code === 0x2d && s.charCodeAt(i + 1) === 0x2d && s.charCodeAt(i + 2) === 0x3e) {
      plain += ' ';
      sawToken = true;
      i += 3;
      continue;
    }
    if (code === 0x3c && s.charCodeAt(i + 1) === 0x21 && s.charCodeAt(i + 2) === 0x2d && s.charCodeAt(i + 3) === 0x2d) {
      plain += ' ';
      sawToken = true;
      i += 4;
      continue;
    }
    if (startsName(s, i)) {
      const [name, next] = consumeName(s, i);
      if (s.charCodeAt(next) === 0x28) {
        const lower = name.toLowerCase();
        scan.functions.push(lower);
        sawToken = true;
        if (lower === 'url') {
          let j = next + 1;
          while (j < s.length && isWhitespace(s.charCodeAt(j))) j++;
          const q = s.charCodeAt(j);
          if (q !== 0x22 && q !== 0x27) {
            const [value, after, clean] = consumeUrl(s, j);
            if (!clean) scan.incomplete = true;
            scan.urls.push(value);
            plain += 'url()';
            i = after;
            continue;
          }
        }
        open(lower);
        plain += `${lower}(`;
        i = next + 1;
        continue;
      }
      if (!sawToken) firstName = name;
      sawToken = true;
      plain += name;
      i = next;
      continue;
    }
    if (code === 0x40 && startsName(s, i + 1)) {
      const [name, next] = consumeName(s, i + 1);
      scan.atRule = true;
      plain += `@${name}`;
      sawToken = true;
      i = next;
      continue;
    }
    if (code === 0x28 || code === 0x5b || code === 0x7b) {
      open('');
      plain += s[i];
      sawToken = true;
      i++;
      continue;
    }
    if (code === 0x29 || code === 0x5d || code === 0x7d) {
      const frame = stack.pop();
      if (!frame) scan.incomplete = true;
      else {
        if (IMAGE_FUNCTIONS.has(frame.name)) imageDepth--;
        if (frame.name === 'url' || frame.name === 'src') urlDepth--;
      }
      plain += s[i];
      sawToken = true;
      i++;
      continue;
    }
    if (code === 0x3b && stack.length === 0) {
      finish(i);
      start = i + 1;
      i++;
      continue;
    }
    if (code === 0x3a && stack.length === 0 && firstName !== null && !scan.property) {
      scan.property = firstName.toLowerCase();
    }
    plain += s[i];
    sawToken = true;
    i++;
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

/**
 * Something in CSS that makes the browser load an address: a url() (an
 * unquoted url token or the url() function with a string), or an @import.
 * `start` and `end` give where it is written: the whole url(), or for an
 * import the whole statement from `@` through its `;`.
 */
export interface CssReference {
  kind: 'url' | 'import';
  start: number;
  end: number;
  /** The quote the address was written in, or '' for an unquoted url(). */
  quote: string;
  /** The address as the browser reads it: escapes decoded, CSS white space around an unquoted one taken off. */
  value: string;
  /** An import names its sheet with a string or a url(). */
  form?: 'string' | 'url';
}

/** Where a comment from `i` ends: after its `*` + `/`, or at the end of the text. */
function skipComment(s: string, i: number): number {
  const end = s.indexOf('*/', i + 2);
  return end < 0 ? s.length : end + 2;
}

/** Where the function whose arguments start at `i` ends: after its closing bracket, or at the end of the text. */
function skipFunctionRest(s: string, i: number): number {
  const closers: number[] = [0x29];
  let j = i;
  while (j < s.length && closers.length > 0) {
    const code = s.charCodeAt(j);
    if (code === 0x2f && s.charCodeAt(j + 1) === 0x2a) j = skipComment(s, j);
    else if (code === 0x22 || code === 0x27) j = consumeString(s, j)[1];
    else if (validEscape(s, j)) j = consumeEscape(s, j)[1];
    else {
      if (code === 0x28) closers.push(0x29);
      else if (code === 0x5b) closers.push(0x5d);
      else if (code === 0x7b) closers.push(0x7d);
      else if (code === closers[closers.length - 1]) closers.pop();
      j++;
    }
  }
  return j;
}

/**
 * Every url() and @import in a style attribute or a sheet, read as CSS
 * Syntax 3 tokenizes it, in one pass. A `url(` inside a comment or a string,
 * or one that continues a name (`myurl(`, `#url(`, `1url(`), is no url().
 * An import's statement ends at the next `;` outside brackets, strings and
 * comments, at the end of the block it is in, or at the end of the text.
 */
export function cssReferences(css: string): CssReference[] {
  const s = css;
  const out: CssReference[] = [];
  // Imports whose `;` hasn't come yet, with the bracket depth they stand at.
  // A closing bracket settles the deeper ones, so the stack is ordered by
  // depth and is settled from the top: each import is settled once.
  const pending: Array<{ ref: CssReference; depth: number }> = [];
  // The import written with url() that waits for its url() to be read.
  let awaitingUrl: CssReference | null = null;
  let depth = 0;
  const settle = (end: number, atDepth: number) => {
    while (pending.length > 0 && pending[pending.length - 1].depth >= atDepth) pending.pop()!.ref.end = end;
  };

  let i = 0;
  while (i < s.length) {
    const code = s.charCodeAt(i);
    if (code === 0x2f && s.charCodeAt(i + 1) === 0x2a) {
      i = skipComment(s, i);
      continue;
    }
    if (code === 0x22 || code === 0x27) {
      i = consumeString(s, i)[1];
      continue;
    }
    if (startsNumber(s, i)) {
      i = consumeNumber(s, i);
      if (startsName(s, i)) i = consumeName(s, i)[1];
      else if (s.charCodeAt(i) === 0x25) i++;
      continue;
    }
    if (code === 0x23 && (isNameChar(s.charCodeAt(i + 1)) || validEscape(s, i + 1))) {
      i = consumeName(s, i + 1)[1];
      continue;
    }
    if (code === 0x2d && s.charCodeAt(i + 1) === 0x2d && s.charCodeAt(i + 2) === 0x3e) {
      i += 3;
      continue;
    }
    if (code === 0x40 && startsName(s, i + 1)) {
      const at = i;
      const [name, next] = consumeName(s, i + 1);
      i = next;
      if (name.toLowerCase() !== 'import') continue;
      // The address: white space and comments may come first.
      let j = next;
      for (;;) {
        if (j < s.length && isWhitespace(s.charCodeAt(j))) j++;
        else if (s.charCodeAt(j) === 0x2f && s.charCodeAt(j + 1) === 0x2a) j = skipComment(s, j);
        else break;
      }
      const q = s.charCodeAt(j);
      if (q === 0x22 || q === 0x27) {
        const [value, after] = consumeString(s, j);
        const ref: CssReference = { kind: 'import', form: 'string', start: at, end: s.length, quote: s[j], value };
        out.push(ref);
        pending.push({ ref, depth });
        i = after;
      } else if (startsName(s, j)) {
        const [fn, afterName] = consumeName(s, j);
        if (fn.toLowerCase() === 'url' && s.charCodeAt(afterName) === 0x28) {
          const ref: CssReference = { kind: 'import', form: 'url', start: at, end: s.length, quote: '', value: '' };
          out.push(ref);
          pending.push({ ref, depth });
          awaitingUrl = ref;
          // The url() itself is read on as any other.
          i = j;
        }
      }
      continue;
    }
    if (startsName(s, i)) {
      const [name, next] = consumeName(s, i);
      if (s.charCodeAt(next) !== 0x28) {
        i = next;
        continue;
      }
      if (name.toLowerCase() !== 'url') {
        depth++;
        i = next + 1;
        continue;
      }
      let j = next + 1;
      while (j < s.length && isWhitespace(s.charCodeAt(j))) j++;
      const q = s.charCodeAt(j);
      if (q === 0x22 || q === 0x27) {
        let [value, after] = consumeString(s, j);
        // A line break makes it a bad string, which loads nothing; what
        // follows up to the quote or the bracket is still judged with it.
        if (after < s.length && isNewline(s.charCodeAt(after))) {
          let k = after;
          while (k < s.length && s.charCodeAt(k) !== q && s.charCodeAt(k) !== 0x29) k++;
          value += s.slice(after, k);
        }
        const end = skipFunctionRest(s, after);
        out.push({ kind: 'url', start: i, end, quote: s[j], value });
        if (awaitingUrl) {
          awaitingUrl.value = value;
          awaitingUrl = null;
        }
        i = end;
      } else {
        const [value, end] = consumeUrl(s, j);
        out.push({ kind: 'url', start: i, end, quote: '', value });
        if (awaitingUrl) {
          awaitingUrl.value = value;
          awaitingUrl = null;
        }
        i = end;
      }
      continue;
    }
    if (code === 0x28 || code === 0x5b || code === 0x7b) {
      depth++;
    } else if (code === 0x29 || code === 0x5d || code === 0x7d) {
      // A block that ends ends the statements inside it.
      settle(i, depth);
      depth = Math.max(0, depth - 1);
    } else if (code === 0x3b) {
      settle(i + 1, depth);
    }
    i++;
  }
  settle(s.length, 0);
  return out;
}
