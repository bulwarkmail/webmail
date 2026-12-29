import { currentStoreEpoch } from "@/lib/store-epoch";
import type { Email } from "@/lib/jmap/types";
import { emailKeyFor } from "@/lib/thread-utils";
import { listRowSource } from "@/stores/email/routing";
import { resolveSelectedEmails } from "@/stores/email/source-batches";
import type { EmailStore, StoreGet } from "@/stores/email/types";

/** What a row's account and folder are looked up by. */
const placeOf = (state: EmailStore) => [
  state.viewingAccountId, state.selectedMailbox, state.selectedKeyword, state.selectedKeywordAccountId, state.isUnifiedView, state.unifiedRole,
  state.crossView, state.searchQuery, state.searchFilters, state.searchMailboxId,
];

/**
 * Whether the list on screen is still of the same folder or search, in the same login.
 * Reading that list again changes nothing about it.
 */
export function captureListPlace(get: StoreGet): () => boolean {
  const place = placeOf(get());
  const epoch = currentStoreEpoch();
  return () => currentStoreEpoch() === epoch && placeOf(get()).every((part, i) => part === place[i]);
}

/** What a yes acts on (askedAbout). */
export interface AskedView {
  /** The list the question was about: where the messages, their account and their folder are looked up. */
  get: StoreGet;
  /** That list for the store's actions, when another one is on screen by now; none while it is still shown. */
  view: EmailStore | undefined;
  /** The messages can't be reached any more: do nothing, and say so. */
  gone: boolean;
  /**
   * The messages with the folders and flags they have by now, as Undo puts them back. One that
   * has left the list since is not among them.
   */
  messages: Email[];
}

/** The rows of `view` with the folders and keywords the list on screen has for the same messages. */
function withNewerRows(view: EmailStore, now: EmailStore): EmailStore {
  const nameIn = (state: EmailStore) => {
    const sourceOf = listRowSource(state);
    return (email: Email) => {
      const { login, account } = sourceOf(email);
      return account ? JSON.stringify([login, account, email.id]) : null;
    };
  };
  const nameNow = nameIn(now);
  const nameThen = nameIn(view);
  const newer = new Map([...[...now.threadEmailsCache.values()].flat(), ...now.emails].map((email) => [nameNow(email), email]));
  const renewed = (email: Email): Email => {
    const name = nameThen(email);
    const row = name ? newer.get(name) : undefined;
    return row ? { ...email, mailboxIds: row.mailboxIds, keywords: row.keywords } : email;
  };
  return {
    ...view,
    emails: view.emails.map(renewed),
    threadEmailsCache: new Map([...view.threadEmailsCache].map(([key, members]) => [key, members.map(renewed)])),
    selectedEmail: view.selectedEmail && renewed(view.selectedEmail),
  };
}

/**
 * Notes what a question about `messages` is about, before it is asked: the list they are in,
 * which says their account and folder. Another folder can be open by the time the user says
 * yes. Call the result once they did, and act on what it returns. Without `messages`: about
 * one read outside the list, which has a login and account of its own, so only the folder
 * open beside it counts.
 */
export function askedAbout(get: StoreGet, messages: readonly Email[] = []): () => AskedView {
  const asked = get();
  const epoch = currentStoreEpoch();
  const isSameList = captureListPlace(get);
  const keys = new Set(messages.map(emailKeyFor));
  /** Those of the messages `state` holds, by key: rows, members of unfolded conversations, the open one. */
  const heldIn = (state: EmailStore): Map<string, Email> => {
    if (keys.size === 0) return new Map();
    const rows = resolveSelectedEmails({ ...state, selectedEmailKeys: keys });
    const open = state.selectedEmail && keys.has(emailKeyFor(state.selectedEmail)) ? [state.selectedEmail] : [];
    return new Map([...open, ...rows].map((email) => [emailKeyFor(email), email]));
  };
  const held = heldIn(asked);
  const answer = (from: StoreGet, view: EmailStore | undefined): AskedView => {
    const now = heldIn(from());
    return {
      get: from, view, gone: held.size > 0 && now.size === 0,
      messages: messages.flatMap((email) => {
        const key = emailKeyFor(email);
        return now.get(key) ?? (held.has(key) ? [] : [email]);
      }),
    };
  };
  return () => {
    if (isSameList()) return answer(get, undefined);
    // Another login is on screen: they can't be reached from here.
    if (currentStoreEpoch() !== epoch) return { get, view: undefined, gone: true, messages: [] };
    // The folder lists as they are now: one that came in later names the folder's account.
    const now = get();
    const view = withNewerRows({ ...asked, mailboxes: now.mailboxes, accountMailboxes: now.accountMailboxes }, now);
    return answer(() => view, view);
  };
}
