// A plugin's `pattern` for a settings field, matched in time linear in the
// text. The pattern comes from the plugin: run by the browser's or Node's
// backtracking engine, `(a+)+` against forty characters takes hours, on the
// server (the manifest check tests a field's defaults) or on the page (the
// settings form tests every keystroke).
//
// The pattern is compiled to an automaton and run as a set of states over
// the text (Thompson's construction, as RE2 does), so no input can make it
// backtrack. It supports what a field pattern needs: characters, escapes,
// classes, ".", groups, alternation, the quantifiers (greedy or lazy, which
// match the same for a whole-text test), ^ $ \b \B. Backreferences and
// lookaround need backtracking and are refused, as is a pattern that grows
// past MAX_STATES once its counted repeats are written out.
//
// Each single-character piece (a literal, an escape, a class) is checked by
// the native engine on one character, so its meaning is exactly the native
// one with the `u` flag.

export const MAX_PATTERN_LENGTH = 500;
/** The longest text a pattern is tested on; longer text doesn't match. */
export const MAX_TESTED_LENGTH = 2000;
const MAX_STATES = 4000;

type Node =
  | { kind: 'char'; source: string }
  | { kind: 'assert'; what: '^' | '$' | 'b' | 'B' }
  | { kind: 'seq'; items: Node[] }
  | { kind: 'alt'; options: Node[] }
  | { kind: 'repeat'; node: Node; min: number; max: number };

class Unsupported extends Error {}

function parse(source: string): Node {
  let i = 0;
  const peek = () => source[i];

  function alternation(): Node {
    const options = [sequence()];
    while (peek() === '|') { i++; options.push(sequence()); }
    return options.length === 1 ? options[0] : { kind: 'alt', options };
  }

  function sequence(): Node {
    const items: Node[] = [];
    while (i < source.length && peek() !== '|' && peek() !== ')') {
      const node = atom();
      items.push(quantified(node));
    }
    return items.length === 1 ? items[0] : { kind: 'seq', items };
  }

  function quantified(node: Node): Node {
    let min: number, max: number;
    const c = peek();
    if (c === '*') { min = 0; max = Infinity; i++; }
    else if (c === '+') { min = 1; max = Infinity; i++; }
    else if (c === '?') { min = 0; max = 1; i++; }
    else if (c === '{') {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(source.slice(i));
      if (!m) return node;
      min = Number(m[1]);
      max = m[2] === undefined ? min : m[3] === '' ? Infinity : Number(m[3]);
      if (min > 1000 || (max !== Infinity && max > 1000)) throw new Unsupported('repeat too large');
      i += m[0].length;
    } else return node;
    if (node.kind === 'assert') throw new Unsupported('quantified assertion');
    // Lazy matches the same texts as greedy in a whole-text test.
    if (peek() === '?') i++;
    return { kind: 'repeat', node, min, max };
  }

  function atom(): Node {
    const c = peek();
    if (c === '(') {
      i++;
      if (source.startsWith('?:', i)) i += 2;
      else if (source.startsWith('?<', i) && source[i + 2] !== '=' && source[i + 2] !== '!') {
        const end = source.indexOf('>', i);
        if (end === -1) throw new Unsupported('group name');
        i = end + 1;
      } else if (peek() === '?') throw new Unsupported('lookaround');
      const inner = alternation();
      if (peek() !== ')') throw new Unsupported('unclosed group');
      i++;
      return inner;
    }
    if (c === '^' || c === '$') { i++; return { kind: 'assert', what: c }; }
    if (c === '[') {
      const start = i;
      i++;
      if (peek() === '^') i++;
      while (i < source.length && peek() !== ']') i += peek() === '\\' ? 2 : 1;
      if (peek() !== ']') throw new Unsupported('unclosed class');
      i++;
      return { kind: 'char', source: source.slice(start, i) };
    }
    if (c === '\\') {
      const next = source[i + 1];
      if (next === undefined) throw new Unsupported('trailing backslash');
      if (next === 'b' || next === 'B') { i += 2; return { kind: 'assert', what: next }; }
      if (/[1-9]/.test(next) || next === 'k') throw new Unsupported('backreference');
      const m = /^\\(?:[pP]\{[^}]*\}|u\{[0-9A-Fa-f]+\}|u[0-9A-Fa-f]{4}|x[0-9A-Fa-f]{2}|c[A-Za-z]|[\s\S])/.exec(source.slice(i));
      i += m![0].length;
      return { kind: 'char', source: m![0] };
    }
    if (c === '*' || c === '+' || c === '?' || c === '{' || c === ')' || c === '|') throw new Unsupported('misplaced');
    const cp = source.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    i += ch.length;
    return { kind: 'char', source: ch === '.' ? '.' : ch.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&') };
  }

  const tree = alternation();
  if (i !== source.length) throw new Unsupported('unbalanced');
  return tree;
}

// The automaton: a list of instructions run by a set of threads.
type Inst =
  | { op: 'char'; test: (ch: string) => boolean }
  | { op: 'assert'; what: '^' | '$' | 'b' | 'B' }
  | { op: 'split'; a: number; b: number }
  | { op: 'jmp'; to: number }
  | { op: 'match' };

function compile(tree: Node): Inst[] {
  const prog: Inst[] = [];
  const matchers = new Map<string, (ch: string) => boolean>();
  const grow = () => { if (prog.length > MAX_STATES) throw new Unsupported('too many states'); };

  function charTest(source: string): (ch: string) => boolean {
    let test = matchers.get(source);
    if (!test) {
      const re = new RegExp(`^(?:${source})$`, 'u');
      test = (ch) => re.test(ch);
      matchers.set(source, test);
    }
    return test;
  }

  function emit(node: Node): void {
    grow();
    switch (node.kind) {
      case 'char':
        prog.push({ op: 'char', test: charTest(node.source) });
        return;
      case 'assert':
        prog.push({ op: 'assert', what: node.what });
        return;
      case 'seq':
        for (const item of node.items) emit(item);
        return;
      case 'alt': {
        const jumps: number[] = [];
        node.options.forEach((option, k) => {
          if (k < node.options.length - 1) {
            const split = prog.length;
            prog.push({ op: 'split', a: split + 1, b: -1 });
            emit(option);
            jumps.push(prog.length);
            prog.push({ op: 'jmp', to: -1 });
            (prog[split] as { b: number }).b = prog.length;
          } else {
            emit(option);
          }
        });
        for (const j of jumps) (prog[j] as { to: number }).to = prog.length;
        return;
      }
      case 'repeat': {
        for (let k = 0; k < node.min; k++) {
          const before = prog.length;
          emit(node.node);
          // Nothing written: an empty group or a {0} inside, and the other
          // rounds write nothing either. MAX_STATES doesn't count them.
          if (prog.length === before) break;
        }
        if (node.max === Infinity) {
          const split = prog.length;
          prog.push({ op: 'split', a: split + 1, b: -1 });
          emit(node.node);
          prog.push({ op: 'jmp', to: split });
          (prog[split] as { b: number }).b = prog.length;
        } else {
          const splits: number[] = [];
          for (let k = node.min; k < node.max; k++) {
            splits.push(prog.length);
            prog.push({ op: 'split', a: prog.length + 1, b: -1 });
            emit(node.node);
          }
          for (const s of splits) (prog[s] as { b: number }).b = prog.length;
        }
        return;
      }
    }
  }

  emit(tree);
  prog.push({ op: 'match' });
  grow();
  return prog;
}

const WORD = /^\w$/u;

/** A plugin pattern ready to test whole texts. */
export interface PluginPattern {
  /** Whether all of `text` matches; false for text longer than MAX_TESTED_LENGTH. */
  test(text: string): boolean;
}

function run(prog: Inst[], text: string): boolean {
  if (text.length > MAX_TESTED_LENGTH) return false;
  const chars = Array.from(text);
  const isWord = (k: number) => k >= 0 && k < chars.length && WORD.test(chars[k]);
  let current: number[] = [];
  let seen = new Uint8Array(prog.length);

  const add = (list: number[], pc: number, pos: number) => {
    const stack = [pc];
    while (stack.length > 0) {
      const at = stack.pop()!;
      if (seen[at]) continue;
      seen[at] = 1;
      const inst = prog[at];
      if (inst.op === 'jmp') stack.push(inst.to);
      else if (inst.op === 'split') { stack.push(inst.b); stack.push(inst.a); }
      else if (inst.op === 'assert') {
        const boundary = isWord(pos - 1) !== isWord(pos);
        const ok = inst.what === '^' ? pos === 0
          : inst.what === '$' ? pos === chars.length
            : inst.what === 'b' ? boundary : !boundary;
        if (ok) stack.push(at + 1);
      } else list.push(at);
    }
  };

  add(current, 0, 0);
  for (let pos = 0; pos < chars.length; pos++) {
    const ch = chars[pos];
    const next: number[] = [];
    seen = new Uint8Array(prog.length);
    for (const pc of current) {
      const inst = prog[pc];
      if (inst.op === 'char' && inst.test(ch)) add(next, pc + 1, pos + 1);
    }
    current = next;
    if (current.length === 0) return false;
  }
  return current.some((pc) => prog[pc].op === 'match');
}

/**
 * `source` as a whole-text pattern, or null when it is too long, isn't a
 * valid expression with the `u` flag, or uses what can't run in linear time
 * (backreferences, lookaround, very large counted repeats).
 */
export function compilePluginPattern(source: unknown): PluginPattern | null {
  if (typeof source !== 'string' || !source || source.length > MAX_PATTERN_LENGTH) return null;
  try {
    // Compiling is safe; only matching can take long. This checks the syntax
    // exactly as the native engine reads it.
    new RegExp(source, 'u');
    const prog = compile(parse(source));
    return { test: (text: string) => run(prog, text) };
  } catch {
    return null;
  }
}
