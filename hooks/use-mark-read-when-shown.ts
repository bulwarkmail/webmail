"use client";

import { useEffect, useRef } from "react";
import type { Email } from "@/lib/jmap/types";
import { actionKeyFor } from "@/lib/mail-origin";
import { scheduleAutoMarkAsRead } from "@/lib/mark-as-read-delay";
import { useSettingsStore } from "@/stores/settings-store";
import { useIsTabInFront } from "@/hooks/use-pane-context";

/**
 * Marks an unread message read while it is shown, after the user's
 * mark-as-read delay. Once per message: a message the user marks unread
 * again while it is on screen stays unread. The reader and every unfolded
 * conversation message use this; without a handler nothing is marked. A tab of
 * the Pro shell behind another one shows nothing: its delay stops, and starts
 * again when the tab comes to the front.
 */
export function useMarkReadWhenShown(
  email: Email | null | undefined,
  open: boolean,
  onMarkAsRead?: (emailId: string, read: boolean, opts?: { automatic?: boolean }) => void,
) {
  const tabInFront = useIsTabInFront();
  const shown = open && tabInFront;
  // A new handler identity must not restart the timer: it reads the latest.
  const handlerRef = useRef(onMarkAsRead);
  handlerRef.current = onMarkAsRead;
  const hasHandler = !!onMarkAsRead;
  const key = email ? actionKeyFor(email) : null;
  // The message this marked read, or found read: toggled back to unread, it stays so.
  const autoMarkedRef = useRef<string | null>(null);
  // Another message open in the same place starts over.
  useEffect(() => {
    autoMarkedRef.current = null;
  }, [key]);

  useEffect(() => {
    if (!email || !shown || !hasHandler) return;
    if (email.keywords?.$seen) {
      autoMarkedRef.current = key;
      return;
    }
    if (autoMarkedRef.current === key) return;
    const emailId = email.id;
    return scheduleAutoMarkAsRead(useSettingsStore.getState().markAsReadDelay, () => {
      autoMarkedRef.current = key;
      handlerRef.current?.(emailId, true, { automatic: true });
    });
    // Keyed to the message and $seen: the whole object changes with every keyword.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, email?.keywords?.$seen, shown, hasHandler]);
}
