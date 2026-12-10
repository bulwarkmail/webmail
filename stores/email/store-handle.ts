import type { StoreApi } from "zustand";
import type { EmailStore } from "@/stores/email/types";

let store: StoreApi<EmailStore> | null = null;

/**
 * The email store, for the helpers of its actions. The store binds itself
 * here when it is created, so the helper modules read and write it without
 * importing the module that creates it.
 */
export function bindEmailStore(api: StoreApi<EmailStore>): void {
  store = api;
}

function api(): StoreApi<EmailStore> {
  if (!store) throw new Error('The email store is not created yet');
  return store;
}

/**
 * The store, or null while nothing has created it yet: code outside the mail
 * view (an account switch, a sign-out) then has no mail state to touch.
 */
export function emailStoreIfCreated(): StoreApi<EmailStore> | null {
  return store;
}

/** The store's state now. */
export const emailState = (): EmailStore => api().getState();

/** Writes to the store, as its setState. */
export const setEmailState: StoreApi<EmailStore>['setState'] = (partial, replace) =>
  api().setState(partial as never, replace as never);
