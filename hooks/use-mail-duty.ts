"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { createListeners } from "@/lib/listeners";

/** The mail views on the page: Mail itself first, then the folders' tabs in the order they opened. */
let views: { id: object; isMail: boolean }[] = [];
const listeners = createListeners();

function change(next: typeof views): void {
  views = next;
  listeners.notify();
}

/** True while the page has no mail view at all: on Calendar, Contacts, Files, Settings. */
export function useNoMailView(): boolean {
  return useSyncExternalStore(listeners.subscribe, () => views.length === 0, () => false);
}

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
  return useSyncExternalStore(listeners.subscribe, () => views[0]?.id === id || (isMail && !views[0]?.isMail), () => isMail);
}

/** Whether a mail view is mounted and doing the page's mail work (the first mail view, see useMailDuty). */
export function hasMailDuty(): boolean {
  return views.length > 0;
}

/** Subscribes to whether a mail view is on duty, for hosts that step aside while Mail is open. */
export function useMailDutyActive(): boolean {
  return useSyncExternalStore(listeners.subscribe, hasMailDuty, () => false);
}
