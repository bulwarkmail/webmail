import { createStore, type StoreApi } from "zustand";
import type { Email } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { sameFlags } from "@/lib/pro-message-flags";
import { subscribePushStateChanges } from "@/lib/push-events";
import { useAuthStore } from "@/stores/auth-store";
import { createEmailActions } from "@/stores/email/actions";
import { holdOpenedRows } from "@/stores/email/folder-list";
import { initialEmailState } from "@/stores/email/initial-state";
import { listRowSource } from "@/stores/email/routing";
import { withRowKeywords } from "@/stores/email/row-patches";
import { followShownFolderList } from "@/stores/email/slices/list";
import { followListChange } from "@/stores/email/slices/push";
import { registerEmailStore } from "@/stores/email/store-handle";
import type { EmailStore } from "@/stores/email/types";

/**
 * What all mail stores have in common: the folders, counts and quota of every login, the
 * scheduled mail, and what is being sent. It is the main store's. A tab's store shows it
 * and writes it there. Everything else (the list, the selection, the search, the open
 * message) is the tab's own.
 */
const SHARED = [
  "mailboxes", "accountMailboxes", "accountSharedMailboxes", "mailboxSyncStates", "quota", "tagCounts",
  "processingReadStatus", "isPushConnected", "lastPushUpdate", "newEmailNotification",
  "unifiedCounts", "crossUnreadCount", "unifiedScope",
  "scheduledEmails", "scheduledEmailIds", "scheduledSubmissionByEmailId", "scheduledTotal", "scheduledHasMore",
  "scheduledNextPosition", "scheduledTotalByAccount", "isLoadingScheduled", "pendingUndoSend", "undoHolds",
  "lastScheduledSubmissionIds", "spamUndoCache",
] as const satisfies readonly (keyof EmailStore)[];

/** Actions about nothing but that: they run in the main store, so there is one of each. */
const MAIN_ACTIONS = [
  "setMailboxes", "setAccountMailboxes", "clearAccountMailboxes", "fetchAccountMailboxes", "fetchMailboxes", "applyMailboxDelta",
  "setQuota", "fetchQuota", "fetchTagCounts", "prefetchInitialData", "refreshUnifiedCounts", "refreshCrossCounts",
  "setPushConnected", "handleStateChange", "clearNewEmailNotification",
  "noteUndoHold", "clearPendingUndoSend", "fetchScheduledEmails", "loadMoreScheduledEmails", "refreshScheduledMetadata",
  "cancelScheduledEmail", "cancelScheduledEmailForEdit", "rescheduleScheduledEmail", "cancelUndoSend", "sendEmail", "sendRawEmail",
] as const satisfies readonly (keyof EmailStore)[];

const isShared = (key: string): boolean => (SHARED as readonly string[]).includes(key);
const pick = (state: EmailStore, keys: readonly (keyof EmailStore)[]): Partial<EmailStore> =>
  Object.fromEntries(keys.map((key) => [key, state[key]]));

/** The stores that show mail now: the main one and those of open tabs. */
const mailViews = new Set<StoreApi<EmailStore>>();

/** A message read, starred or tagged in one view is that in every other that lists it. */
function shareFlags(from: StoreApi<EmailStore>, state: EmailStore, prev: EmailStore): void {
  if (mailViews.size < 2 || (state.emails === prev.emails && state.selectedEmail === prev.selectedEmail)) return;
  const sourceOf = listRowSource(state);
  const sourceBefore = listRowSource(prev);
  const nameOf = (source: ReturnType<typeof sourceOf>, id: string) => JSON.stringify([source.login, source.account, id]);
  const before = new Map<string, Email>();
  for (const email of prev.selectedEmail ? [...prev.emails, prev.selectedEmail] : prev.emails) before.set(nameOf(sourceBefore(email), email.id), email);
  const changed = (state.selectedEmail ? [...state.emails, state.selectedEmail] : state.emails).filter((email) => {
    const old = before.get(nameOf(sourceOf(email), email.id));
    return old && old.keywords !== email.keywords && !sameFlags(old.keywords, email.keywords);
  });
  if (changed.length === 0) return;
  const keywords = new Map(changed.map((email) => [nameOf(sourceOf(email), email.id), email.keywords ?? {}]));
  for (const view of mailViews) {
    if (view === from) continue;
    const other = view.getState();
    const otherSource = listRowSource(other);
    const isTarget = (email: Email) => {
      const now = keywords.get(nameOf(otherSource(email), email.id));
      return !!now && !sameFlags(now, email.keywords);
    };
    if (!other.emails.some(isTarget) && !(other.selectedEmail && isTarget(other.selectedEmail))) continue;
    for (const [name, now] of keywords) {
      const isThis = (email: Email) => nameOf(otherSource(email), email.id) === name;
      view.setState((s) => withRowKeywords(s, isThis, () => now));
    }
  }
}

export interface TabEmailStore {
  store: StoreApi<EmailStore>;
  /** Shows what the other stores do, and the pushes of its login. Returns the end of it, for a tab that closed. */
  follow: () => () => void;
}

/** A mail store for a tab, showing folder `mailboxId` of `login`. It stays with that login, whichever is active. */
export function createTabEmailStore(main: StoreApi<EmailStore>, { login, mailboxId }: { login: string; mailboxId: string }): TabEmailStore {
  // Null is how a store says "the active login's", whose folders are `mailboxes`.
  const viewing = () => (useAuthStore.getState().activeAccountId === login ? null : login);
  const store = createStore<EmailStore>((_set, get) => ({
    ...initialEmailState(),
    ...createEmailActions((partial) => store.setState(partial), get),
    ...pick(main.getState(), SHARED),
    ...pick(main.getState(), MAIN_ACTIONS),
    // New mail is announced once, by the main store.
    handleNewEmailNotification: () => {},
    selectedMailbox: mailboxId,
    viewingAccountId: viewing(),
  }));
  const own = store.setState;
  store.setState = ((partial: Partial<EmailStore> | ((state: EmailStore) => Partial<EmailStore>)) => {
    const state = store.getState();
    const next = typeof partial === "function" ? partial(state) : partial;
    if (next === state) return;
    own(next);
    const shared = Object.fromEntries(Object.entries(next).filter(([key]) => isShared(key)));
    if (Object.keys(shared).length > 0) main.setState(shared);
  }) as typeof store.setState;
  registerEmailStore(store);
  holdOpenedRows(store);
  followShownFolderList(store);

  /** What the main store has by now of what they share. */
  const takeShared = (state: EmailStore) => {
    const here = store.getState();
    const changed = SHARED.filter((key) => state[key] !== here[key]);
    if (changed.length > 0) own(pick(state, changed));
  };
  const follow = () => {
    mailViews.add(main);
    mailViews.add(store);
    takeShared(main.getState());
    own({ viewingAccountId: viewing() });
    const stops = [
      main.subscribe((state, prev) => {
        if (SHARED.some((key) => state[key] !== prev[key])) takeShared(state);
        shareFlags(main, state, prev);
      }),
      store.subscribe((state, prev) => shareFlags(store, state, prev)),
      // The active login changed: this folder's stays, under its other name. What was on
      // its way was dropped with the switch (lib/store-epoch), so it is asked for again.
      useAuthStore.subscribe((auth, prev) => {
        if (auth.activeAccountId === prev.activeAccountId || !auth.isAuthenticated) return;
        own({ viewingAccountId: viewing(), isLoadingMore: false });
        const { isLoading, selectedMailbox, fetchEmails } = store.getState();
        if (isLoading && auth.client) void fetchEmails(auth.client, selectedMailbox);
      }),
      subscribePushStateChanges((change, client) => {
        const auth = useAuthStore.getState();
        const mine: IJMAPClient | null | undefined = auth.getClientForAccount(login) ?? (login === auth.activeAccountId ? auth.client : null);
        if (client === mine) void followListChange(client, change, store.getState).catch(() => {});
      }),
    ];
    return () => {
      for (const stop of stops) stop();
      mailViews.delete(store);
      if (mailViews.size === 1) mailViews.clear();
    };
  };
  return { store, follow };
}
