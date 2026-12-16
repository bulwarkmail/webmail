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

function jsonOf(value: unknown): string | null {
  if (value === undefined) return null;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null;
  if (isPlainData(value)) {
    let text = json.get(value);
    if (text === undefined) {
      text = JSON.stringify(value);
      json.set(value, text);
    }
    return text;
  }
  return null;
}

/**
 * The JSON of a list or a plain record whose items are primitives or marked
 * plain data, built from each item's shared JSON; null when an item is
 * anything else (then the value goes as it is). Undefined record fields are
 * left out, as JSON does.
 */
export function sharedJson(value: unknown): string | null {
  if (Array.isArray(value)) {
    let shared = false;
    const parts: string[] = [];
    for (const item of value) {
      const part = item === undefined ? 'null' : jsonOf(item);
      if (part === null) return null;
      if (isPlainData(item)) shared = true;
      parts.push(part);
    }
    return shared ? `[${parts.join(',')}]` : null;
  }
  if (isPlainData(value)) return jsonOf(value);
  if (typeof value !== 'object' || value === null || Object.getPrototypeOf(value) !== Object.prototype) return null;
  let any = false;
  const parts: string[] = [];
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    const part = jsonOf(item);
    if (part === null) return null;
    if (isPlainData(item)) any = true;
    parts.push(`${JSON.stringify(key)}:${part}`);
  }
  // Nothing shared in it: as cheap to post as it is.
  return any ? `{${parts.join(',')}}` : null;
}
