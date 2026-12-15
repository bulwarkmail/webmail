import { useCallback, useEffect, useRef } from "react";

/**
 * setTimeout whose pending timers are cleared when the component unmounts.
 *
 * A toolbar that kept its buttons disabled for a moment after an action
 * called setState from a bare timer. When the component was gone by then,
 * the call still reached React; in a test whose environment had already
 * been torn down that threw "window is not defined" and failed the run.
 *
 * A timer asked for after the unmount is not started either: an action that
 * was still running when the component went asks for one in its `finally`.
 */
export function useTimeoutWhileMounted(): (callback: () => void, ms: number) => void {
  // Filled on the first timer: a Set made in the render would be built and
  // dropped on every render of a component that may never ask for one.
  const timers = useRef<Set<ReturnType<typeof setTimeout>> | null>(null);
  const gone = useRef(false);

  useEffect(() => {
    // Back to false for a remount of the same instance (StrictMode).
    gone.current = false;
    return () => {
      gone.current = true;
      const pending = timers.current;
      pending?.forEach(clearTimeout);
      pending?.clear();
    };
  }, []);

  return useCallback((callback: () => void, ms: number) => {
    if (gone.current) return;
    const pending = (timers.current ??= new Set());
    const id = setTimeout(() => {
      pending.delete(id);
      callback();
    }, ms);
    pending.add(id);
  }, []);
}
