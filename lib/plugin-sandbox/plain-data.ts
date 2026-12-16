// Values the host hands to many plugin frames at once (the open message's
// view goes to every plugin with onEmailOpen, to each reader slot's frame
// and to each shouldShow). postMessage copies a value per frame on the
// page's thread, walking the whole object each time: for a message with its
// source and text, about 160 kB per plugin per open.
//
// A value marked here is plain JSON data (strings, numbers, booleans, null,
// arrays and plain objects, no functions, dates or binary data) and is never
// changed after it is made. It is turned into JSON once, and each frame gets
// that string, which postMessage copies without walking it; the frame's
// runtime parses it back. The frame gets the same data as before.

const marked = new WeakSet<object>();
const json = new WeakMap<object, string>();

/** Mark `value` as plain JSON data that won't change. Returns it. */
export function markPlainData<T extends object>(value: T): T {
  marked.add(value);
  return value;
}

export function isPlainData(value: unknown): value is object {
  return typeof value === 'object' && value !== null && marked.has(value);
}

/** How deep a list or record around marked data is put together here. */
const MAX_DEPTH = 4;

interface Composed { text: string; shared: boolean }

/**
 * JSON of `value`, with each marked part's shared JSON; null for anything
 * JSON would change (a function, a date, a map, binary data, a number that
 * isn't finite).
 */
function compose(value: unknown, depth: number): Composed | null {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return { text: JSON.stringify(value), shared: false };
  if (typeof value === 'number') return Number.isFinite(value) ? { text: String(value), shared: false } : null;
  if (typeof value !== 'object') return null;
  if (marked.has(value)) {
    let text = json.get(value);
    if (text === undefined) {
      text = JSON.stringify(value);
      json.set(value, text);
    }
    return { text, shared: true };
  }
  if (depth >= MAX_DEPTH) return null;
  let shared = false;
  const parts: string[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      const part = item === undefined ? { text: 'null', shared: false } : compose(item, depth + 1);
      if (!part) return null;
      shared ||= part.shared;
      parts.push(part.text);
    }
    return { text: `[${parts.join(',')}]`, shared };
  }
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return null;
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    const part = compose(item, depth + 1);
    if (!part) return null;
    shared ||= part.shared;
    parts.push(`${JSON.stringify(key)}:${part.text}`);
  }
  return { text: `{${parts.join(',')}}`, shared };
}

/**
 * The JSON of a value that holds marked plain data somewhere (a hook's
 * arguments, a shouldShow context, a slot's props), built from the marked
 * parts' shared JSON; null when it holds none (it is as cheap to post as it
 * is) or anything JSON would change (then it goes as it is). Undefined
 * record fields are left out, as JSON does.
 */
export function sharedJson(value: unknown): string | null {
  const composed = compose(value, 0);
  return composed && composed.shared ? composed.text : null;
}
