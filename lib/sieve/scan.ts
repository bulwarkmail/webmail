/**
 * The lexical pieces of a Sieve script that the parser and the marker
 * readers skip over (RFC 5228 2.2-2.4): quoted strings, `text:` blocks,
 * `#` and bracketed comments.
 *
 * Markers that set regions of a script apart (plugin sections, the server
 * rules region, Nextcloud's regions) are `#` comments. The same text inside
 * a string is data: a rule's value or an auto-reply may hold any line, and a
 * marker read there would turn that data into live Sieve on the next save.
 * So markers are only looked for in the comments `topLevelCommentLines`
 * finds.
 */
import { unescapeSieveString } from '@/lib/sieve/strings';

/** Past a quoted string that starts at `i` (on its opening quote). */
export function skipStringLit(s: string, i: number): number {
  i++;
  while (i < s.length) {
    if (s[i] === '\\') { i += 2; continue; }
    if (s[i] === '"') return i + 1;
    i++;
  }
  return s.length;
}

/** To the line break that ends a `#` comment starting at `i`. */
export function skipHashComment(s: string, i: number): number {
  while (i < s.length && s[i] !== '\n') i++;
  return i;
}

/** Past a bracketed comment starting at `i` (on its slash). */
export function skipBlockComment(s: string, i: number): number {
  const end = s.indexOf('*/', i + 2);
  return end === -1 ? s.length : end + 2;
}

/** Past a `text:` string starting at `i`: every line up to and including the lone ".". */
export function skipMultiLineString(s: string, i: number): number {
  let line = s.indexOf('\n', i) + 1;
  if (line === 0) return s.length;
  while (line < s.length) {
    const nl = s.indexOf('\n', line);
    const next = nl === -1 ? s.length : nl + 1;
    if (s.slice(line, next).replace(/\r?\n$/, '') === '.') return next;
    line = next;
  }
  return s.length;
}

/** Whether a `text:` string starts at `i`: the tag, not the end of a longer word. */
export function startsMultiLineString(s: string, i: number): boolean {
  return (s[i] === 't' || s[i] === 'T') &&
    s.slice(i, i + 5).toLowerCase() === 'text:' &&
    !/\w/.test(s[i - 1] ?? '');
}

/** Past the quoted string, `text:` string or comment that starts at `i`; `i` itself when none does. */
export function skipToken(s: string, i: number): number {
  const c = s[i];
  if (c === '"') return skipStringLit(s, i);
  if (c === '#') return skipHashComment(s, i);
  if (c === '/' && s[i + 1] === '*') return skipBlockComment(s, i);
  return startsMultiLineString(s, i) ? skipMultiLineString(s, i) : i;
}

/**
 * The values of the strings in `s`, in order: quoted ones and `text:` ones.
 * Those in comments don't count, nor one that never ends.
 */
export function stringValues(s: string): string[] {
  const values: string[] = [];
  let i = 0;
  while (i < s.length) {
    const end = skipToken(s, i);
    if (end === i) { i++; continue; }
    if (s[i] === '"') {
      const quoted = /^"((?:[^"\\]|\\[\s\S])*)"$/.exec(s.slice(i, end));
      if (quoted) values.push(unescapeSieveString(quoted[1]));
    } else if (s[i] !== '#' && s[i] !== '/') {
      // The lines between the tag's own and the lone ".", a dot doubled at
      // the start of a line being one (RFC 5228 2.4.2).
      const text = /^((?:[\s\S]*\n)?)\.\r?\n?$/.exec(s.slice(pastLine(s, i), end));
      if (text) values.push(text[1].replace(/^\.\./gm, '.'));
    }
    i = end;
  }
  return values;
}

/**
 * The start offsets of the lines that hold nothing but a `#` comment (blanks
 * before it allowed) at the top level of `content`: outside every quoted
 * string, `text:` block and bracketed comment, and outside every block, test
 * list and string list. Only these lines can be markers.
 */
export function topLevelCommentLines(content: string): number[] {
  const found: number[] = [];
  let depth = 0;
  let i = 0;
  while (i < content.length) {
    const c = content[i];
    if (c === '"') { i = skipStringLit(content, i); continue; }
    if (c === '/' && content[i + 1] === '*') { i = skipBlockComment(content, i); continue; }
    if (c === '#') {
      const lineStart = content.lastIndexOf('\n', i - 1) + 1;
      if (depth === 0 && /^[ \t]*$/.test(content.slice(lineStart, i))) found.push(lineStart);
      i = skipHashComment(content, i);
      continue;
    }
    if (startsMultiLineString(content, i)) { i = skipMultiLineString(content, i); continue; }
    if (c === '{' || c === '(' || c === '[') depth++;
    else if ((c === '}' || c === ')' || c === ']') && depth > 0) depth--;
    i++;
  }
  return found;
}

/** The line at `start` without its line break. */
export function lineAt(content: string, start: number): string {
  const nl = content.indexOf('\n', start);
  return content.slice(start, nl === -1 ? content.length : nl).replace(/\r$/, '');
}

/** The offset just past the line holding `at` (past its line break). */
export function pastLine(content: string, at: number): number {
  const nl = content.indexOf('\n', at);
  return nl === -1 ? content.length : nl + 1;
}
