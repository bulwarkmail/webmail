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
 * Keys compare with Object.is, arrays element by element (an array never
 * equals a string). Only the newest request of the current key is
 * remembered: when the key changes, what was asked for the old one is
 * forgotten, and coming back to it takes a new request (the caller's effect
 * starts one for every key change).
 *
 * The current key is taken over in a layout effect, not during render: from
 * a render until its commit the hook still holds the key of the screen on
 * show, so an answer landing in that gap is checked against what is visible.
 * Requests started from effects run after the commit and see the new key.
 */
export function useLatestRequest<K>(key: K): (forKey: K) => () => boolean {
  const current = useRef(key);
  const newest = useRef<{ key: K; token: number } | null>(null);
  const counter = useRef(0);

  useLayoutEffect(() => {
    current.current = key;
    if (newest.current && !sameKey(newest.current.key, key)) newest.current = null;
  });

  return useCallback((forKey: K) => {
    const mine = ++counter.current;
    if (sameKey(forKey, current.current)) newest.current = { key: forKey, token: mine };
    return () => sameKey(current.current, forKey) && newest.current?.token === mine;
  }, []);
}

function sameKey(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((part, i) => Object.is(part, b[i]));
  }
  return Object.is(a, b);
}
