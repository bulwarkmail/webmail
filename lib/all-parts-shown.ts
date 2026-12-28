import { useCallback, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import type { Email } from '@/lib/jmap/types';

/**
 * Messages only partly covered by a signature of which the user asked for all
 * parts, by their body: the same object in the list, the reader and the reply
 * made from it, so all of them agree on what the message shows (joinedBody).
 */
const shown = new WeakSet<object>();
const listeners = new Set<() => void>();

export function allPartsShown(email: Pick<Email, 'bodyValues'> | null | undefined): boolean {
  return !!email?.bodyValues && shown.has(email.bodyValues);
}

function setAllParts(bodyValues: object, on: boolean): void {
  if (shown.has(bodyValues) === on) return;
  if (on) shown.add(bodyValues);
  else shown.delete(bodyValues);
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/**
 * For the view a message is open in: whether all its parts are shown, and how
 * to show them. A message opened anew starts without; it is set back then, not
 * when the view closes, since a reply may take the view's place and still ask.
 */
export function useAllPartsShown(email: Email | null | undefined): { all: boolean; showAll: () => void } {
  const id = email?.id;
  const bodyValues = email?.bodyValues;
  const all = useSyncExternalStore(subscribe, () => allPartsShown(email), () => false);
  const last = useRef<{ id?: string; bodyValues?: object }>({});
  useLayoutEffect(() => {
    const before = last.current;
    last.current = { id, bodyValues };
    if (!bodyValues || (before.id === id && before.bodyValues === bodyValues)) return;
    // Loaded again while it is open: it stays as it is shown.
    setAllParts(bodyValues, before.id === id && !!before.bodyValues && shown.has(before.bodyValues));
  }, [id, bodyValues]);
  const showAll = useCallback(() => { if (bodyValues) setAllParts(bodyValues, true); }, [bodyValues]);
  return { all, showAll };
}
