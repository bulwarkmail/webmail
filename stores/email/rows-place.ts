import type { StoreApi } from "zustand";
import { useAuthStore } from "@/stores/auth-store";
import type { EmailStore } from "@/stores/email/types";

// Opening another folder leaves the rows of the one before in the list, so a
// quick switch doesn't flicker, until its own are in. They are in sight for a
// moment and in the store for as long as the server takes, and nothing may be
// done to them there: a tick, a key or a click would take a message the open
// folder doesn't show.

/** What of the store says which folder or tag is open. */
type OpenList = Pick<EmailStore, 'viewingAccountId' | 'selectedMailbox' | 'selectedKeyword' | 'selectedKeywordAccountId'>;
interface Place { viewing: string | null; login: string | null; list: string }

/** The folder or tag each list of rows was read for. */
const readFor = new WeakMap<readonly unknown[], Place>();

const placeOf = ({ viewingAccountId: viewing, selectedMailbox, selectedKeyword, selectedKeywordAccountId }: OpenList): Place => ({
  viewing,
  login: viewing ?? useAuthStore.getState().activeAccountId,
  // The folder behind a tag is not on screen, and changes without it.
  list: JSON.stringify(selectedKeyword ? ['tag', selectedKeyword, selectedKeywordAccountId] : ['folder', selectedMailbox]),
});

/** The folder or tag open, as a key to compare. */
export function openListKey(state: OpenList): string {
  const { login, list } = placeOf(state);
  return `${login ?? ''}|${list}`;
}

// A login's folder stays the same one when that login becomes the active one
// and goes by "the active login's" (null), and the other way round. The rows
// kept for an account are put back a moment before it is the active one.
const isSamePlace = (a: Place, b: Place) => a.list === b.list && (a.viewing === b.viewing || a.login === b.login);

/** Notes `rows`, about to be listed, as read for the folder or tag open now. Made from rows listed before (`given`), they stay those rows' folder's. */
export function noteRowsRead<T extends readonly unknown[]>(rows: T, given: readonly unknown[], open: OpenList): T {
  readFor.set(rows, readFor.get(given) ?? placeOf(open));
  return rows;
}

/** Whether the rows in the list are still those of the folder or tag open before. */
export function hasOldRows(state: OpenList & Pick<EmailStore, 'emails' | 'isScheduledView'>): boolean {
  if (state.emails.length === 0 || state.isScheduledView) return false;
  const place = readFor.get(state.emails);
  return !!place && !isSamePlace(place, placeOf(state));
}

/** Keeps the note when the rows change in the list: a mark set or a message gone leaves the others where they were read. */
export function followRowsPlace(store: StoreApi<EmailStore>): void {
  readFor.set(store.getState().emails, placeOf(store.getState()));
  store.subscribe((state, prev) => {
    if (state.emails === prev.emails || readFor.has(state.emails)) return;
    const now = placeOf(state);
    const before = readFor.get(prev.emails);
    const listed = new Set(prev.emails);
    const isChange = !!before && !isSamePlace(before, now) && isSamePlace(placeOf(prev), now)
      && state.emails.some((email) => listed.has(email));
    readFor.set(state.emails, isChange ? before : now);
  });
}
