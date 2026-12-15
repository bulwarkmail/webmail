import { useCallback, useRef } from "react";

/**
 * Lets only the newest of overlapping requests write its answer.
 *
 * `begin()` starts a request and returns a check that stays true until the
 * next `begin()`. A load whose parameters changed while it was on its way
 * (another page, another search, another login) asks the check after its
 * await and drops its answer when a newer load has started, so a slow
 * earlier answer can't replace a faster later one.
 */
export function useLatestRequest(): () => () => boolean {
  const latest = useRef(0);
  return useCallback(() => {
    const mine = ++latest.current;
    return () => latest.current === mine;
  }, []);
}
