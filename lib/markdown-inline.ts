/** A piece of a Markdown line: plain text, or the text inside one mark. */
export interface InlinePiece {
  kind: 'text' | 'bold' | 'code' | 'italic';
  text: string;
}

/** What `.` in a pattern doesn't match. */
const LINE_END = /[\n\r\u2028\u2029]/g;
/** A star with no star next to it: what opens and closes italics. */
const SINGLE_STAR = /(?<!\*)\*(?!\*)/g;

/** Where `pattern` next matches at or after a position. The positions asked for only grow, so the text is read once. */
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

interface Mark {
  kind: 'bold' | 'code' | 'italic';
  start: number;
  end: number;
  text: string;
}

/** The next match of a mark at or after a position, kept until the reading passes its start. */
function nextMark(kind: Mark['kind'], pattern: RegExp, text: string): (from: number) => Mark | null {
  let mark: Mark | null = null;
  let done = false;
  return (from) => {
    if (!done && (!mark || mark.start < from)) {
      pattern.lastIndex = from;
      const match = pattern.exec(text);
      mark = match && { kind, start: match.index, end: pattern.lastIndex, text: match[1] };
      done = !match;
    }
    return mark;
  };
}

/**
 * The bold, code and italic parts of one line and the text between them,
 * leftmost first (bold before code before italic at one place). Reads the
 * line in step with its length.
 */
export function inlinePieces(line: string): InlinePiece[] {
  const bold = nextMark('bold', /\*\*(.+?)\*\*/g, line);
  const code = nextMark('code', /`([^`]+)`/g, line);
  const italic = nextMark('italic', /(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, line);
  const singleStar = nextIndex(new RegExp(SINGLE_STAR), line);
  const lineEnd = nextIndex(new RegExp(LINE_END), line);

  // A star right behind the mark before it opens italics as well, although
  // that mark may have ended with a star: "**a***b*".
  const italicAt = (from: number): Mark | null => {
    if (from === 0 || line[from] !== '*' || line[from - 1] !== '*' || line[from + 1] === '*') return null;
    const close = singleStar(from + 2);
    return close < lineEnd(from + 1) ? { kind: 'italic', start: from, end: close + 1, text: line.slice(from + 1, close) } : null;
  };

  const pieces: InlinePiece[] = [];
  let from = 0;
  while (from < line.length) {
    let first: Mark | null = null;
    for (const mark of [bold(from), code(from), italicAt(from) ?? italic(from)]) {
      if (mark && (!first || mark.start < first.start)) first = mark;
    }
    if (!first) break;
    if (first.start > from) pieces.push({ kind: 'text', text: line.slice(from, first.start) });
    pieces.push({ kind: first.kind, text: first.text });
    from = first.end;
  }
  if (from < line.length) pieces.push({ kind: 'text', text: line.slice(from) });
  return pieces;
}
