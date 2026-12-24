import type { StoreApi } from "zustand";
import type { EmailStore, StoreGet } from "@/stores/email/types";

let store: StoreApi<EmailStore> | null = null;

const stores = new WeakMap<StoreGet, StoreApi<EmailStore>>();

/** Every store, the main one and a tab's own, so a helper finds it by the `get` it was handed. */
export function registerEmailStore(api: StoreApi<EmailStore>): void {
  stores.set(api.getState, api);
}

/** The store `get` reads; the main one for a `get` of no store. */
export function emailStoreOf(get: StoreGet): StoreApi<EmailStore> | null {
  return stores.get(get) ?? store;
}

/**
 * The email store, for the helpers of its actions. The store binds itself
 * here when it is created, so the helper modules read and write it without
 * importing the module that creates it.
 */
export function bindEmailStore(api: StoreApi<EmailStore>): void {
  store = api;
  registerEmailStore(api);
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

/**
 * The main view's state for a helper that is handed the store it works for (`get`), where
 * the caller has no mail view of its own: a composer's tab, a plugin. Null while no store
 * was created.
 */
export function mainMailView(): (() => EmailStore) | null {
  return store?.getState ?? null;
}

/** The main store's state now, for what every store shares and for the main view itself. */
export const emailState = (): EmailStore => api().getState();

/** Writes to the main store, as its setState. */
export const setEmailState: StoreApi<EmailStore>['setState'] = (partial, replace) =>
  api().setState(partial as never, replace as never);
