/**
 * Tells the host when a script in a plugin's frame, and not the user, brought
 * the keyboard focus into it (focus-guard.ts). Runs in the frame, before any
 * code of the plugin.
 *
 * A call to focus() dispatches the event while the script that made it still
 * runs. A click, Tab, a screen reader, voice control and the arrows over a
 * phone's keyboard move the focus with no script running. Two signs show
 * which it is, and both have to say "a script":
 *
 * - No microtask runs between two listeners while a script waits below them.
 *   Firefox runs none for a Tab either.
 * - The stack holds more than the listener.
 *
 * The plugin's code runs in the same frame and can hide both, so the host
 * watches for itself as well (focus-guard.ts).
 */

/** A script that moves the focus this soon after a click or a key in the frame does it for the user. */
const USER_INPUT_MS = 1500;

/** The calls on the stack: `at f (…)` in Chromium, `f@…` elsewhere, where a `*` marks what only led to this one. */
function framesOn(stack: unknown): number {
  if (typeof stack !== 'string') return 0;
  const lines = stack.split('\n');
  const asynchronous = lines.findIndex((line) => /^[^@]*\*/.test(line));
  return (asynchronous < 0 ? lines : lines.slice(0, asynchronous)).filter((line) => /^\s*at |@/.test(line)).length;
}

/**
 * Puts the settings for stacks back to those a page starts with, until the
 * returned function is called: a library's own limit or format counts for
 * all of the page.
 */
function plainStacks(StackError: ErrorConstructor, define: typeof Object.defineProperty, read: typeof Object.getOwnPropertyDescriptor): () => void {
  const settings = [['stackTraceLimit', 10], ['prepareStackTrace', undefined]] as const;
  const before = settings.map(([name]) => read(StackError, name));
  try {
    for (const [name, value] of settings) define(StackError, name, { value, configurable: true, writable: true, enumerable: true });
  } catch { /* fixed by the page: they stay as they are */ }
  return () => {
    settings.forEach(([name], i) => {
      try {
        if (before[i]) define(StackError, name, before[i]);
        else delete (StackError as unknown as Record<string, unknown>)[name];
      } catch { /* as above */ }
    });
  };
}

/** Calls `report` each time a script brings the focus into this window, until the returned function is called. */
export function watchScriptFocus(report: () => void): () => void {
  // Taken now: the plugin's code can redefine them later.
  const now = Date.now;
  const StackError = Error;
  const define = Object.defineProperty;
  const read = Object.getOwnPropertyDescriptor;
  const microtask = queueMicrotask.bind(window);
  let scriptRunning = true;
  let lastInput = -Infinity;

  const onInput = (event: Event) => {
    if (event.isTrusted) lastInput = now();
  };
  const before = (event: Event) => {
    if (event.target !== event.currentTarget) return;
    scriptRunning = true;
    microtask(() => { scriptRunning = false; });
  };
  const onFocus = (event: Event) => {
    if (event.target !== event.currentTarget || !scriptRunning || now() - lastInput < USER_INPUT_MS) return;
    const restore = plainStacks(StackError, define, read);
    const { stack } = new StackError();
    restore();
    // This listener is one of them.
    if (framesOn(stack) === 1) return;
    report();
  };
  // A screen reader presses a button with a click alone.
  const inputs = ['pointerdown', 'keydown', 'click'] as const;
  for (const type of inputs) window.addEventListener(type, onInput, { capture: true, passive: true });
  window.addEventListener('focus', before, true);
  window.addEventListener('focus', onFocus, true);
  return () => {
    for (const type of inputs) window.removeEventListener(type, onInput, true);
    window.removeEventListener('focus', before, true);
    window.removeEventListener('focus', onFocus, true);
  };
}
