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
let nextPlainDataId = 1;
const plainDataIds = new WeakMap<object, number>();

/** Max distinct marked objects cached per sandbox frame channel. */
export const PLAIN_DATA_CACHE_LIMIT = 16;

export type PlainDataChannel = Map<number, true>;
export type PlainDataCache = Map<number, unknown>;

const DEF_KEY = '__bulwark_pd_def';
const REF_KEY = '__bulwark_pd_ref';

function idOf(value: object): number {
  let id = plainDataIds.get(value);
  if (id === undefined) {
    id = nextPlainDataId++;
    plainDataIds.set(value, id);
  }
  return id;
}

function lruSet<V>(map: Map<number, V>, id: number, value: V): void {
  map.delete(id);
  map.set(id, value);
  if (map.size > PLAIN_DATA_CACHE_LIMIT) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

function clonePlainData<T>(value: T): T {
  return typeof structuredClone === 'function'
    ? structuredClone(value)
    : JSON.parse(JSON.stringify(value)) as T;
}

/** Mark `value` as plain JSON data that won't change. Returns it. */
export function markPlainData<T extends object>(value: T): T {
  marked.add(value);
  return value;
}

export function isPlainData(value: unknown): boolean {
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
function compose(value: unknown, depth: number, channel?: PlainDataChannel): Composed | null {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return { text: JSON.stringify(value), shared: false };
  if (typeof value === 'number') return Number.isFinite(value) ? { text: String(value), shared: false } : null;
  if (typeof value !== 'object') return null;
  if (marked.has(value)) {
    if (channel) {
      const id = idOf(value);
      if (channel.has(id)) {
        lruSet(channel, id, true);
        return { text: `{"${REF_KEY}":${id}}`, shared: true };
      }
      let text = json.get(value);
      if (text === undefined) {
        text = JSON.stringify(value);
        json.set(value, text);
      }
      lruSet(channel, id, true);
      return { text: `{"${DEF_KEY}":${id},"v":${text}}`, shared: true };
    }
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
      const part = item === undefined ? { text: 'null', shared: false } : compose(item, depth + 1, channel);
      if (!part) return null;
      shared ||= part.shared;
      parts.push(part.text);
    }
    return { text: `[${parts.join(',')}]`, shared };
  }
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return null;
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    const part = compose(item, depth + 1, channel);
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
 * record fields are left out, as JSON does. When `channel` is supplied, each
 * marked value is sent once and replaced by a small reference until evicted.
 */
export function sharedJson(value: unknown, channel?: PlainDataChannel): string | null {
  const staged = channel ? new Map(channel) : undefined;
  const composed = compose(value, 0, staged);
  if (!composed || !composed.shared) return null;
  if (channel && staged) {
    channel.clear();
    for (const id of staged.keys()) channel.set(id, true);
  }
  return composed.text;
}

const hasOwn = Object.prototype.hasOwnProperty;

function hydrateShared(node: unknown, depth: number, cache: PlainDataCache): unknown {
  if (node === null || typeof node !== 'object' || depth > MAX_DEPTH) return node;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      node[i] = hydrateShared(node[i], depth + 1, cache);
    }
    return node;
  }
  const rec = node as Record<string, unknown>;
  if (hasOwn.call(rec, DEF_KEY) && hasOwn.call(rec, 'v') && typeof rec[DEF_KEY] === 'number' && Object.keys(rec).length === 2) {
    const id = rec[DEF_KEY] as number;
    lruSet(cache, id, rec.v);
    return clonePlainData(rec.v);
  }
  if (hasOwn.call(rec, REF_KEY) && typeof rec[REF_KEY] === 'number' && Object.keys(rec).length === 1) {
    const id = rec[REF_KEY] as number;
    if (!cache.has(id)) throw new Error(`Missing cached plain data id ${id}`);
    const cached = cache.get(id);
    lruSet(cache, id, cached);
    return clonePlainData(cached);
  }
  if (depth >= MAX_DEPTH) return node;
  for (const key of Object.keys(rec)) {
    rec[key] = hydrateShared(rec[key], depth + 1, cache);
  }
  return rec;
}

/** Decode a string produced by `sharedJson` and resolve any channel references. */
export function parseSharedJson(raw: string, cache: PlainDataCache): unknown {
  return hydrateShared(JSON.parse(raw), 0, cache);
}
