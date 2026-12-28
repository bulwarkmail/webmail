import { createListeners } from '@/lib/listeners';

/**
 * A request to this app's server that runs as one of the browser's logins names its cookie
 * slot, and the account this window has there. Another window can have signed that account
 * out and somebody else in to the slot: the server refuses the request then
 * (lib/stalwart/slot-account.ts), and this window hears of it. apiFetch adds the account, so
 * a caller only names the slot. The account is compared when the window names one.
 */

export const SLOT_HEADER = 'X-JMAP-Cookie-Slot';
/** encodeURIComponent of the JSON of [server, user name]. */
export const SLOT_ACCOUNT_HEADER = 'X-JMAP-Cookie-Account';
/** On the refusal: the slot holds another account. */
export const SLOT_REFUSED_HEADER = 'X-JMAP-Cookie-Refused';

export interface SlotAccount {
  serverUrl: string;
  username: string;
}

let accountInSlot: (slot: number) => SlotAccount | null | undefined = () => null;

/** stores/account-store.ts knows them; here so that apiFetch needs no store. */
export function setSlotAccounts(lookup: typeof accountInSlot): void {
  accountInSlot = lookup;
}

function slotOf(headers: HeadersInit | undefined): number | null {
  const slot = headers ? new Headers(headers).get(SLOT_HEADER) : null;
  return slot === null || !/^\d+$/.test(slot) ? null : Number(slot);
}

/** The headers with the account of the slot they name. */
export function withSlotAccount<T extends HeadersInit | undefined>(headers: T): T | Record<string, string> {
  const slot = slotOf(headers);
  const account = slot === null ? null : accountInSlot(slot);
  if (!account) return headers;
  return {
    ...(headers instanceof Headers || Array.isArray(headers) ? Object.fromEntries(new Headers(headers)) : headers),
    [SLOT_ACCOUNT_HEADER]: encodeURIComponent(JSON.stringify([account.serverUrl, account.username])),
  };
}

export function readSlotAccount(value: string | null): SlotAccount | null {
  if (!value) return null;
  try {
    const named = JSON.parse(decodeURIComponent(value)) as unknown;
    if (!Array.isArray(named) || typeof named[0] !== 'string' || typeof named[1] !== 'string') return null;
    return { serverUrl: named[0], username: named[1] };
  } catch {
    return null;
  }
}

const refused = createListeners<[slot: number]>();

/** Calls the listener with a slot this app's server says holds another account than this window has there. */
export const onSlotRefused = refused.subscribe;

/** For every answer of this app's server to a request with these headers. */
export function noteSlotAnswer(response: Response, headers: HeadersInit | undefined): void {
  if (response?.status !== 409 || !response.headers?.get?.(SLOT_REFUSED_HEADER)) return;
  const slot = slotOf(headers);
  if (slot !== null) refused.notify(slot);
}
