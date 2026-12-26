import { useCallback, useEffect, useRef, useState } from "react";

export interface PromiseDialog<Request, Answer> {
  /** What the open dialog asks, or null while it is closed. */
  request: Request | null;
  /** Opens the dialog; the promise settles with the answer, or `dismissed` when it closes without one. */
  open: (request: Request) => Promise<Answer>;
  /** Settles the open dialog's promise. The dialog closes through `close` after it. */
  answer: (value: Answer) => void;
  /** Closes the dialog; a promise still open settles with `dismissed`. */
  close: () => void;
}

/**
 * A dialog that is awaited: `await open(request)` shows it and resolves with
 * what the user picked. Unmounting settles a pending promise with
 * `dismissed`, so no caller waits forever.
 */
export function usePromiseDialog<Request, Answer>(dismissed: Answer): PromiseDialog<Request, Answer> {
  const [request, setRequest] = useState<Request | null>(null);
  const resolveRef = useRef<((value: Answer) => void) | null>(null);
  const dismissedRef = useRef(dismissed);

  useEffect(() => {
    const onUnmount = dismissedRef.current;
    return () => {
      const resolve = resolveRef.current;
      resolveRef.current = null;
      resolve?.(onUnmount);
    };
  }, []);

  const open = useCallback(
    (next: Request) =>
      new Promise<Answer>((resolve) => {
        // One still open is dismissed: its caller must not wait for ever.
        resolveRef.current?.(dismissedRef.current);
        resolveRef.current = resolve;
        setRequest(next);
      }),
    [],
  );

  const answer = useCallback((value: Answer) => {
    const resolve = resolveRef.current;
    resolveRef.current = null;
    resolve?.(value);
  }, []);

  const close = useCallback(() => {
    answer(dismissedRef.current);
    setRequest(null);
  }, [answer]);

  return { request, open, answer, close };
}
