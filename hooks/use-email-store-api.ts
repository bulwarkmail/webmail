import { useContext } from "react";
import type { StoreApi } from "zustand";
import { useEmailStore } from "@/stores/email-store";
import { EmailStoreContext } from "@/stores/email/context";
import type { EmailStore } from "@/stores/email/types";

/**
 * The mail store of the view a component is in: a folder's own in its tab, the main one
 * everywhere else. For handlers and helpers, which read it when they run. What a component
 * draws comes from useEmailStore(selector), which picks the same store.
 */
export function useEmailStoreApi(): StoreApi<EmailStore> {
  return useContext(EmailStoreContext) ?? useEmailStore;
}

/** Whether a mail view is a folder's own tab, with a store of its own. */
export function useIsFolderTab(): boolean {
  return useContext(EmailStoreContext) !== null;
}
