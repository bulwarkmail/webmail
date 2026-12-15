"use client";

import { useEffect, useRef } from "react";
import { changesAnyType, subscribePushStateChanges } from "@/lib/push-events";

// An upload of several files reports FileNode once per file: one listing.
const REFRESH_DELAY_MS = 500;

/**
 * Lists the open folder again when push reports a FileNode change in the
 * signed-in login, so a file added elsewhere (WebDAV, another device) shows
 * up without Refresh (#2087).
 */
export function useFilesPushRefresh(refresh: () => void, enabled: boolean): void {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribePushStateChanges((change, _client, role) => {
      if (role !== "active" || !changesAnyType(change, ["FileNode"])) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        refreshRef.current();
      }, REFRESH_DELAY_MS);
    });
    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, [enabled]);
}
