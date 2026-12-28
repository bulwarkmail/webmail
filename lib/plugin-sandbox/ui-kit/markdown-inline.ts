/**
 * The inline marks of the kit's Markdown (markdown.tsx), read once from left
 * to right: a mark is only looked at where its closing one is still to come,
 * so the time grows with the text and not faster.
 */

export type InlineToken =
  | { kind: 'text' | 'code' | 'bold' | 'strike' | 'italic' | 'url'; text: string }
  | { kind: 'link'; text: string; href: string }
  | { kind: 'break' };

const LINK = /\[([^\]\n]{1,500})\]\(\s*<?([^)\s>]{1,2000})>?(?:\s+"[^"]*")?\s*\)/y;
const ANGLE_URL = /<(https?:\/\/[^>\s]{1,2000})>/y;
const BARE_URL = /(https?:\/\/[^\s<]{1,2000}[^\s<.,;:!?)\]'"])/y;

function matchAt(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

/** Where `pattern` first matches at or after a position; the positions asked for only grow. */
function nextIndex(pattern: RegExp, text: string): (from: number) => number {
  let at = -1;
  return (from) => {
    if (at < from) {
      pattern.lastIndex = from;
      at = pattern.exec(text)?.index ?? Infinity;
    }
    return at;
  };
}

/** Where a run of exactly `length` backticks next starts after a position; the positions asked for only grow. */
function backtickRuns(text: string): (length: number, after: number) => number {
  const starts = new Map<number, { at: number[]; next: number }>();
  for (const run of text.matchAll(/`+/g)) {
    const known = starts.get(run[0].length);
    if (known) known.at.push(run.index);
    else starts.set(run[0].length, { at: [run.index], next: 0 });
  }
  return (length, after) => {
    const runs = starts.get(length);
    if (!runs) return Infinity;
    while (runs.next < runs.at.length && runs.at[runs.next] <= after) runs.next++;
    return runs.at[runs.next] ?? Infinity;
  };
}

const isWordChar = (char: string | undefined) => char !== undefined && /\w/.test(char);
const isSpace = (char: string | undefined) => char === undefined || /\s/.test(char);

export function inlineTokens(text: string): InlineToken[] {
  const run = backtickRuns(text);
  // A closing mark stands right behind something that isn't a space. A pair
  // of the same character is the other mark's, so no single one closes on it.
  const closers = {
    '**': nextIndex(/(?<=\S)\*\*/g, text),
    '__': nextIndex(/(?<=\S)__/g, text),
    '~~': nextIndex(/(?<=\S)~~/g, text),
    '*': nextIndex(/(?<=\S)(?<!(?<!\*)\*)\*(?![\w*])/g, text),
    '_': nextIndex(/(?<=\S)(?<!(?<!_)_)_(?![\w*])/g, text),
  };

  /** The text a mark at `at` holds, when it opens here and closes later. */
  const inside = (mark: keyof typeof closers, at: number): string | null => {
    if (!text.startsWith(mark, at)) return null;
    // An underscore inside a word is part of the word.
    if (mark[0] === '_' && isWordChar(text[at - 1])) return null;
    const start = at + mark.length;
    if (isSpace(text[start])) return null;
    const end = closers[mark](start + 1);
    return end === Infinity ? null : text.slice(start, end);
  };

  /** The mark that starts at `at`, and where it ends. */
  const tokenAt = (at: number): { token: InlineToken; end: number } | null => {
    switch (text[at]) {
      case '\n':
        return { token: { kind: 'break' }, end: at + 1 };
      case '`': {
        let length = 1;
        while (text[at + length] === '`') length++;
        const after = at + length;
        for (let ticks = length; ticks > 0; ticks--) {
          const end = run(ticks, after);
          if (end !== Infinity) return { token: { kind: 'code', text: text.slice(at + ticks, end) }, end: end + ticks };
        }
        return null;
      }
      case '[': {
        const link = matchAt(LINK, text, at);
        return link && { token: { kind: 'link', text: link[1], href: link[2] }, end: at + link[0].length };
      }
      case '<': {
        const url = matchAt(ANGLE_URL, text, at);
        return url && { token: { kind: 'url', text: url[1] }, end: at + url[0].length };
      }
      case 'h': {
        const url = matchAt(BARE_URL, text, at);
        return url && { token: { kind: 'url', text: url[1] }, end: at + url[0].length };
      }
      case '*':
      case '_':
      case '~': {
        const char = text[at];
        const double = inside(char === '*' ? '**' : char === '_' ? '__' : '~~', at);
        if (double !== null) return { token: { kind: char === '~' ? 'strike' : 'bold', text: double }, end: at + double.length + 4 };
        const single = char === '~' ? null : inside(char, at);
        return single === null ? null : { token: { kind: 'italic', text: single }, end: at + single.length + 2 };
      }
      default:
        return null;
    }
  };

  const tokens: InlineToken[] = [];
  const candidates = /[\n`[<h*_~]/g;
  let from = 0;
  for (let next = candidates.exec(text); next; next = candidates.exec(text)) {
    const at = next.index;
    const found = tokenAt(at);
    if (!found) {
      // A run of backticks that opens nothing doesn't open anything from its middle either.
      if (text[at] === '`') while (text[candidates.lastIndex] === '`') candidates.lastIndex++;
      continue;
    }
    if (at > from) tokens.push({ kind: 'text', text: text.slice(from, at) });
    tokens.push(found.token);
    from = found.end;
    candidates.lastIndex = from;
  }
  if (from < text.length) tokens.push({ kind: 'text', text: text.slice(from) });
  return tokens;
}
