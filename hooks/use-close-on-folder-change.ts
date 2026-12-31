"use client";

import { useEffect } from "react";
import type { StoreApi } from "zustand";
import { openListKey } from "@/stores/email/list-requests";
import type { EmailStore } from "@/stores/email/types";

/**
 * Closes something asked for messages of the open folder or tag once another
 * one is open: they are of a folder left by then. It watches only while it is
 * open, so a click on a folder costs nothing otherwise.
 */
export function useCloseOnFolderChange(store: Pick<StoreApi<EmailStore>, "getState" | "subscribe">, isOpen: boolean, close: () => void): void {
  useEffect(() => {
    if (!isOpen) return;
    const askedIn = openListKey(store.getState());
    return store.subscribe((state) => { if (openListKey(state) !== askedIn) close(); });
  }, [store, isOpen, close]);
}
