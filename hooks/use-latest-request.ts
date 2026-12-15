import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * Lets a request write its answer only while what it was asked for is still
 * on screen.
 *
 * `key` is what the screen shows now: an account, an id, a page and search.
 * `begin(forKey)` starts a request for `forKey` and returns a check that is
 * true while `forKey` is still the current key and no newer request for that
 * same key has started. A request started from an old screen (an action's
 * follow-up reload that finishes after the user moved on) carries the old
 * key, so its answer is dropped even when it started last; the request for
 * the screen on show keeps its answer whenever it arrives.
 *
 * Keys compare with Object.is, arrays element by element.
 *
 * The current key is taken over in a layout effect, not during render: from
 * a render until its commit the hook still holds the key of the screen on
 * show, so an answer landing in that gap is checked against what is visible.
 * Requests started from effects run after the commit and see the new key.
 */
export function useLatestRequest<K>(key: K): (forKey: K) => () => boolean {
  const current = useRef(key);
  const latest = useRef(new Map<unknown, number>());
  const counter = useRef(0);

  useLayoutEffect(() => {
    current.current = key;
  });

  return useCallback((forKey: K) => {
    const mine = ++counter.current;
    const slot = keyOf(forKey);
    latest.current.set(slot, mine);
    return () => sameKey(current.current, forKey) && latest.current.get(slot) === mine;
  }, []);
}

/** One map slot per key: arrays by their elements, anything else as itself. */
function keyOf(key: unknown): unknown {
  return Array.isArray(key) ? JSON.stringify(key.map((part) => (typeof part === "object" && part !== null ? objectId(part) : part))) : key;
}

const ids = new WeakMap<object, number>();
let nextId = 0;
function objectId(value: object): string {
  let id = ids.get(value);
  if (id === undefined) ids.set(value, (id = ++nextId));
  return `#${id}`;
}

function sameKey(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((part, i) => Object.is(part, b[i]));
  return Object.is(a, b);
}
