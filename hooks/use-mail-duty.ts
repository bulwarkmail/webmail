"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

/** The mail views on the page: Mail itself first, then the folders' tabs in the order they opened. */
let views: { id: object; isMail: boolean }[] = [];
const listeners = new Set<() => void>();

function change(next: typeof views): void {
  views = next;
  for (const listener of [...listeners]) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/**
 * True in one mail view: the one that does what the page needs done once. It loads the
 * folders and follows the pushes, sounds new mail, and takes the keys that work from any
 * tab. That is Mail. In Pro, after a reload with a folder's own tab in front, Mail isn't
 * loaded yet, and the folder's tab does it.
 */
export function useMailDuty(isMail: boolean): boolean {
  const [id] = useState(() => ({}));
  useEffect(() => {
    const view = { id, isMail };
    change(isMail ? [view, ...views] : [...views, view]);
    return () => change(views.filter((entry) => entry !== view));
  }, [id, isMail]);
  // Mail takes it from its first render: nothing waits for the round above.
  return useSyncExternalStore(subscribe, () => views[0]?.id === id || (isMail && !views[0]?.isMail), () => isMail);
}
