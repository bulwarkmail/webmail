import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

// A setTimeout, setInterval or requestAnimationFrame whose callback calls a
// React state setter (setFoo(...)) or dispatch(...) must not outlive its
// component: keep its id (assign or return it) so a cleanup can clear it, or
// start it through useTimeoutWhileMounted (hooks/use-timeout-while-mounted.ts).
// A bare timer sets state on an unmounted component, and in a test whose
// environment is already torn down that throws "window is not defined" and
// fails the run.
//
// What this sees: a timer whose own callback text calls a setter directly and
// whose id is dropped. What it does not see, so a pass is no proof that no
// timer outlives its component:
// - a callback that sets state through another function: setTimeout(close),
//   setTimeout(() => close()), a prop such as onClose, a store action;
// - a timer whose id is kept (assigned, returned, passed on, in a ternary)
//   but never cleared on unmount;
// - queueMicrotask, requestIdleCallback and promise continuations.

const ROOT = join(__dirname, '..', '..');
const DIRS = ['components', 'hooks', 'app/(main)'];

// Bare timers judged fine, as "path: text inside the call" with the reason.
const ALLOWED: Record<string, string> = {};

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Index just past the parenthesis that closes the one at `open`. */
function closing(src: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i + 1;
  }
  return src.length;
}

const TIMER = /(?<![\w$])(?:window\.|globalThis\.)?(?:setTimeout|setInterval|requestAnimationFrame)\s*\(/g;
const SETTER = /(?<![\w$.])(?:set(?!Timeout\b|Interval\b)[A-Z]\w*|dispatch)\s*\(/;

/** The timer's id is kept: assigned, returned, or handed to a call or object. */
function kept(src: string, start: number): boolean {
  const before = src.slice(Math.max(0, start - 200), start).trimEnd();
  if (before.endsWith('=>')) return false;
  return /(?:[^=!<>]=|\breturn|[(,:?]|\|\|)$/.test(before);
}

function bareStateTimers(file: string, src: string): string[] {
  const found: string[] = [];
  for (const m of src.matchAll(TIMER)) {
    const start = m.index;
    const call = src.slice(start, closing(src, start + m[0].length - 1));
    if (!SETTER.test(call) || kept(src, start)) continue;
    const allowed = Object.keys(ALLOWED).some((key) => {
      const cut = key.indexOf(': ');
      return key.slice(0, cut) === file && call.includes(key.slice(cut + 2));
    });
    if (!allowed) found.push(`${file}:${src.slice(0, start).split('\n').length}: ${call.replace(/\s+/g, ' ')}`);
  }
  return found;
}

describe('timers that set React state', () => {
  it('the scan finds a bare one and lets a kept one pass', () => {
    expect(bareStateTimers('x.ts', 'onSave(() => { setTimeout(() => setStatus("idle"), 2000); });')).toHaveLength(1);
    expect(bareStateTimers('x.ts', 'ok && setTimeout(() => dispatch({ type: "x" }), 0);')).toHaveLength(1);
    expect(bareStateTimers('x.ts', 'if (!ready) requestAnimationFrame(() => setReady(true));')).toHaveLength(1);
    expect(bareStateTimers('x.ts', 'const frame = requestAnimationFrame(() => setReady(true));')).toEqual([]);
    expect(bareStateTimers('x.ts', 'const later = () => setTimeout(() => setOpen(false), 0);')).toHaveLength(1);
    expect(bareStateTimers('x.ts', 'const t = setTimeout(() => setStatus("idle"), 2000); return () => clearTimeout(t);')).toEqual([]);
    expect(bareStateTimers('x.ts', 'timer.current = window.setTimeout(() => setOpen(false), 9);')).toEqual([]);
    expect(bareStateTimers('x.ts', 'return setTimeout(() => setOpen(false), 9);')).toEqual([]);
    expect(bareStateTimers('x.ts', 'setTimeout(() => el.setAttribute("a", "b"), 0);')).toEqual([]);
    expect(bareStateTimers('x.ts', 'later(() => setStatus("idle"), 2000);')).toEqual([]);
  });

  it('are cleared on unmount in components, hooks and pages', () => {
    const found = DIRS.flatMap((dir) => sources(join(ROOT, dir)).flatMap((path) =>
      bareStateTimers(relative(ROOT, path).split(sep).join('/'), readFileSync(path, 'utf8'))));
    expect(found).toEqual([]);
  });
});
