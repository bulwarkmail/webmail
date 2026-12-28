// Reads a workflow or action file for check-action-pins.mjs and check-run-expressions.mjs.
import { load } from 'js-yaml';

export const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Parses a file; spanOf(node) gives the 1-based lines a mapping or a list covers.
export function parse(text) {
  const spans = new WeakMap();
  const open = [];
  const doc = load(text, {
    listener(event, state) {
      if (event === 'open') {
        open.push(state.line + 1);
        return;
      }
      const start = open.pop();
      if (state.result && typeof state.result === 'object' && !spans.has(state.result)) {
        spans.set(state.result, { start, end: state.line + 1 });
      }
    },
  });
  const raw = text.split(/\r?\n/);
  // The line inside `node` that holds `needle` (a string or a RegExp), else where `node` starts.
  const lineOf = (node, needle) => {
    const span = spans.get(node) ?? { start: 1, end: raw.length };
    if (needle !== undefined) {
      for (let i = span.start - 1; i < Math.min(span.end, raw.length); i++) {
        if (typeof needle === 'string' ? raw[i].includes(needle) : needle.test(raw[i])) return i + 1;
      }
    }
    return span.start;
  };
  return { doc, lineOf };
}
