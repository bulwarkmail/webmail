import type { StoreApi } from "zustand";
import { useEmailStore } from "@/stores/email-store";
import { announceOpenEmail } from "@/stores/email/slices/selection";
import type { EmailStore } from "@/stores/email/types";

/** The mail store of the folder's own tab in front, if one is. */
let front: StoreApi<EmailStore> | null = null;
let stop: (() => void) | undefined;

/**
 * The mail view the user is in, for what acts on "the open message" and "the list" from
 * outside it: the plugins. A folder's own tab while it is in front, else Mail.
 */
export function frontMailView(): StoreApi<EmailStore> {
  return front ?? useEmailStore;
}

/** A folder's own tab came to the front. Returns what to call when it no longer is. */
export function noteFrontMailView(store: StoreApi<EmailStore>): () => void {
  const show = (next: StoreApi<EmailStore> | null) => {
    stop?.();
    front = next;
    stop = next?.subscribe((state, prev) => {
      if (state.selectedEmail !== prev.selectedEmail) announceOpenEmail(state.selectedEmail);
    });
    // For the plugins this message is open now, and the one before isn't.
    announceOpenEmail(frontMailView().getState().selectedEmail);
  };
  show(store);
  return () => { if (front === store) show(null); };
}
