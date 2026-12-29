import { DEFAULT_SEARCH_FILTERS } from "@/lib/jmap/search-utils";
import { useAuthStore } from "@/stores/auth-store";
import { currentStoreEpoch, setUntilSwitch } from "@/lib/store-epoch";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { Email } from "@/lib/jmap/types";
import { emailStoreOf } from "@/stores/email/store-handle";
import type { EmailStore, StoreSet, StoreGet } from "@/stores/email/types";

export function captureEmailListView(get: StoreGet): () => boolean {
  const view = get();
  const activeAccountId = useAuthStore.getState().activeAccountId;
  // A local copy's late answer must not overwrite what the real client loaded.
  const authClient = useAuthStore.getState().client;
  const epoch = currentStoreEpoch();
  return () => {
    const current = get();
    return currentStoreEpoch() === epoch
      && useAuthStore.getState().client === authClient
      && current.viewToken === view.viewToken
      && current.selectedMailbox === view.selectedMailbox
      && current.selectedKeyword === view.selectedKeyword
      && current.viewingAccountId === view.viewingAccountId
      && current.isUnifiedView === view.isUnifiedView
      && current.unifiedRole === view.unifiedRole
      && current.crossView === view.crossView
      && useAuthStore.getState().activeAccountId === activeAccountId;
  };
}

// First-page replacements (including background fetchEmails) take ownership.
// Pagination, refreshCurrentMailbox and delta sync only capture it, so they
// can still merge within this list, but never into a newer search/folder request.
// Each store counts its own.
const emailListRequests = new WeakMap<StoreGet, number>();
const listRequestOf = (get: StoreGet) => emailListRequests.get(get) ?? 0;

/** What of the store says which folder or tag is open. */
type OpenList = Pick<EmailStore, 'viewingAccountId' | 'selectedMailbox' | 'selectedKeyword' | 'selectedKeywordAccountId'>;

/** The folder or tag open, as a key to compare. The folder behind a tag is not on screen, and changes without it. */
export function openListKey({ viewingAccountId, selectedMailbox, selectedKeyword, selectedKeywordAccountId }: OpenList): string {
  const login = viewingAccountId ?? useAuthStore.getState().activeAccountId;
  return JSON.stringify(selectedKeyword ? [login, 'tag', selectedKeyword, selectedKeywordAccountId] : [login, selectedMailbox]);
}

/**
 * Whether the rows in the list are still those of the folder, tag or view
 * open before, while the open one's first page loads. They stay in sight for a
 * moment, so a quick switch doesn't flicker, and in the store until the server
 * answers. Nothing may be done to them there: a tick, a key or a click would
 * take a message the open folder doesn't show. It ends with that request,
 * whatever ends it (beginFirstPage), so a list is never out of use for longer.
 */
export const hasOldRows = (state: Pick<EmailStore, 'oldRows' | 'emails' | 'isScheduledView'>): boolean =>
  state.oldRows === 'loading' && state.emails.length > 0 && !state.isScheduledView;

/**
 * What a message that opens takes with it: rows left of another folder. They may hold it as it
 * was, or another one, and what is done to the open message looks for its row first.
 */
export const withoutOldRows = (state: EmailStore): Partial<EmailStore> => (hasOldRows(state) ? { emails: [] } : {});

/** The open folder's list as it came in, in place of what was there: its rows, and no old ones any more. */
export const newList = (emails: Email[]) => ({ emails, oldRows: false }) satisfies Partial<EmailStore>;

/**
 * No list of the open folder came in: its rows are not known, which an empty folder's are. So
 * nothing takes this for the folder's list, and no baseline says that nothing changed in it.
 */
export const noList = () => ({ emails: [], oldRows: 'left', hasMoreEmails: false, totalEmails: 0, emailListSync: null }) satisfies Partial<EmailStore>;

/**
 * What opening another folder or tag (`next`) drops of the list left. It
 * leaves any unified view, so a pending unified fetch or refresh can't take
 * the new list over (#1102). The rows stay until the next list is in, as old
 * ones.
 */
export function withoutListLeft(state: EmailStore, next: Partial<OpenList> = {}) {
  return {
    oldRows: state.oldRows || (state.emails.length > 0 && openListKey(state) !== openListKey({ ...state, ...next })) ? 'left' : false,
    isLoadingMore: false,
    listError: null,
    selectedEmail: null,
    opening: null,
    isLoadingEmail: false,
    selectedEmailKeys: new Set<string>(),
    // Nor where a range starts: the id can be another account's message in the next list.
    lastSelectedEmailKey: null,
    selectionFocus: null,
    expandedThreadIds: new Set<string>(),
    threadEmailsCache: new Map(),
    threadEmailCounts: new Map(),
    draftThreads: new Map(),
    isLoadingThread: null,
    viewToken: state.viewToken + 1,
    isUnifiedView: false,
    unifiedRole: null,
    crossView: null,
  } satisfies Partial<EmailStore>;
}

/**
 * What a list whose folder is gone leaves: nothing, until the rows of the folder that took its
 * place are in. A search in it ends too. The user went nowhere, so the view doesn't count on
 * (captureOpenFolder).
 */
export function withoutGoneFolder(state: EmailStore) {
  return {
    ...withoutListLeft(state), ...noList(), viewToken: state.viewToken,
    searchQuery: "", searchFilters: { ...DEFAULT_SEARCH_FILTERS }, externalSearchResults: [], externalSearchPending: [],
  } satisfies Partial<EmailStore>;
}

export function captureEmailListRequest(get: StoreGet): () => boolean {
  const request = listRequestOf(get);
  const isCurrentView = captureEmailListView(get);
  return () => request === listRequestOf(get) && isCurrentView();
}

/**
 * The loading flag of an action on the list, for as long as its request is out. Left alone when
 * another list is shown from the start (`shown` false), and once a first page is asked for,
 * which has the flag to itself.
 */
export function listLoading(get: StoreGet, shown: boolean): (isLoading: boolean) => Partial<EmailStore> {
  const request = listRequestOf(get);
  return (isLoading) => (shown && request === listRequestOf(get) ? { isLoading } : {});
}

function captureSearch(get: StoreGet): () => boolean {
  const { searchQuery, searchFilters, searchMailboxId } = get();
  return () => {
    const current = get();
    return current.searchQuery === searchQuery
      && current.searchFilters === searchFilters && current.searchMailboxId === searchMailboxId;
  };
}

// Passive reads must still describe the query they dispatched. In particular,
// quick search writes its query later, after a refresh/page may have started.
export function captureEmailListQuery(get: StoreGet): () => boolean {
  const isCurrentRequest = captureEmailListRequest(get);
  const isCurrentSearch = captureSearch(get);
  return () => isCurrentRequest() && isCurrentSearch();
}

/** Whether the view still shows this folder or search, however often it was read again since. */
export function captureShownList(get: StoreGet): () => boolean {
  const isCurrentView = captureEmailListView(get);
  const isCurrentSearch = captureSearch(get);
  return () => isCurrentView() && isCurrentSearch();
}

/** What the list shows: the login, the folder, tag or merged view, and the search. */
const listPlace = (s: EmailStore) => [
  s.viewingAccountId, s.selectedMailbox, s.selectedKeyword, s.selectedKeywordAccountId, s.isUnifiedView, s.unifiedRole, s.crossView,
  s.searchQuery, s.searchFilters, s.searchMailboxId,
];

/** Whether the list still shows the same, in the same login. Reading it again changes nothing about it. */
export function captureListPlace(get: StoreGet): () => boolean {
  const place = listPlace(get());
  const epoch = currentStoreEpoch();
  return () => currentStoreEpoch() === epoch && listPlace(get()).every((part, i) => part === place[i]);
}

export function beginEmailListRequest(get: StoreGet): () => boolean {
  emailListRequests.set(get, listRequestOf(get) + 1);
  return captureEmailListRequest(get);
}

// ---------------------------------------------------------------------------
// One reading of the list at a time
//
// A first page, a refresh and a delta each write the list as the server had
// it when it answered, and an older answer that comes last would put the older
// list back. States are opaque (RFC 8620 §1.2), so nothing tells the older one
// by looking at it: a refresh or a delta goes out only once the reading before
// it is in. A first page doesn't wait. It replaces the list, so what was still
// being read for the one before no longer counts, and nobody waits for it.
// ---------------------------------------------------------------------------
interface ListReading { firstPage: boolean; epoch: number; over: Promise<void>; end: () => void }

const listReadings = new WeakMap<StoreGet, ListReading>();
/** The reading on its way. One from before an account switch is about another list, and may hang with its server. */
const readingOnItsWay = (get: StoreGet) => {
  const reading = listReadings.get(get);
  return reading?.epoch === currentStoreEpoch() ? reading : undefined;
};

/** Notes a reading of the store's list as the one on its way. Returns what ends it. */
function startListReading(get: StoreGet, firstPage: boolean): () => void {
  const left = listReadings.get(get);
  let settle!: () => void;
  const over = new Promise<void>((resolve) => { settle = resolve; });
  const reading: ListReading = {
    firstPage, epoch: currentStoreEpoch(), over,
    end: () => {
      if (listReadings.get(get) === reading) listReadings.delete(get);
      settle();
    },
  };
  listReadings.set(get, reading);
  left?.end();
  return reading.end;
}

/**
 * Starts a first page's load (beginEmailListRequest); `end` lets the readings that wait for it
 * go on. While the newest one is on its way, rows left from another folder can't be used. If it
 * ends without a list they go, as they can't stand for the folder that is open: `end` says so.
 */
export function beginFirstPage(get: StoreGet): { isCurrentView: () => boolean; end: () => boolean } {
  const isCurrentView = beginEmailListRequest(get);
  const request = listRequestOf(get);
  const over = startListReading(get, true);
  if (get().oldRows === 'left') emailStoreOf(get)?.setState({ oldRows: 'loading' });
  const end = () => {
    const dropped = request === listRequestOf(get) && get().oldRows === 'loading';
    if (dropped) emailStoreOf(get)?.setState(noList());
    over();
    return dropped;
  };
  return { isCurrentView, end };
}

/** Runs a refresh or a delta after the reading on its way, one at a time. */
export async function readListInTurn<T>(get: StoreGet, read: () => Promise<T>): Promise<T> {
  for (let before = readingOnItsWay(get); before; before = readingOnItsWay(get)) await before.over;
  const end = startListReading(get, false);
  try {
    return await read();
  } finally {
    end();
  }
}

/** How long a reading of the folders waits for the one before it: an answer can stall halfway. */
const FOLDER_TURN_MS = 10_000;

interface FolderReading { seq: number; epoch: number; over: Promise<void> }
const folderReadings = new WeakMap<IJMAPClient, FolderReading>();
/** The newest reading of each login that wrote the folders. */
const foldersWritten = new WeakMap<IJMAPClient, number>();
let folderReadingSeq = 0;

export interface FolderTurn {
  /** Whether a later reading, which didn't wait any longer, has written the folders: this one is older. */
  overtaken: () => boolean;
  wrote: () => void;
}

const overOrLate = (reading: FolderReading) => new Promise<void>((resolve) => {
  const timer = setTimeout(resolve, FOLDER_TURN_MS);
  void reading.over.then(() => { clearTimeout(timer); resolve(); });
});

/**
 * Runs a reading of a login's folder list, whole or what a push says changed,
 * after the one on its way: an older answer that comes last would put the older
 * counts back. One from before an account switch is not waited for, any other
 * for a while only.
 */
export function readFoldersInTurn<T>(client: IJMAPClient, read: (turn: FolderTurn) => Promise<T>): Promise<T> {
  const epoch = currentStoreEpoch();
  const seq = ++folderReadingSeq;
  const turn: FolderTurn = {
    overtaken: () => (foldersWritten.get(client) ?? 0) > seq,
    wrote: () => { foldersWritten.set(client, seq); },
  };
  const before = folderReadings.get(client);
  const reading = before?.epoch === epoch ? overOrLate(before).then(() => read(turn)) : read(turn);
  const over = () => { if (folderReadings.get(client)?.seq === seq) folderReadings.delete(client); };
  folderReadings.set(client, { seq, epoch, over: reading.then(over, over) });
  return reading;
}

/** Resolves when no first page is on its way: from then on the list says which state it has. */
export async function firstPageIn(get: StoreGet): Promise<void> {
  for (let before = readingOnItsWay(get); before?.firstPage; before = readingOnItsWay(get)) await before.over;
}

// captureEmailListQuery drops a page in flight once the search input
// changes, so whatever changes it has to clear the page's loading flag too.
export function dropPageOnSearchEdit(state: EmailStore, next: Partial<EmailStore>): Partial<EmailStore> {
  const changed = ('searchQuery' in next && next.searchQuery !== state.searchQuery)
    || ('searchFilters' in next && next.searchFilters !== state.searchFilters)
    || ('searchMailboxId' in next && next.searchMailboxId !== state.searchMailboxId);
  return changed ? { ...next, isLoadingMore: false } : next;
}

// fetchUnifiedEmails/fetchCrossView start a new view generation of their own,
// so they cannot tell that the user left while the caller was still awaiting
// something (e.g. the unified account list). Such callers capture this before
// the await and skip the fetch if it reports false; otherwise the unified view
// is switched back on over the folder the user picked meanwhile (#1102).
export function captureViewToken(get: StoreGet): () => boolean {
  const token = get().viewToken;
  // The token outlives a change of login, whose view is another one.
  const epoch = currentStoreEpoch();
  return () => get().viewToken === token && currentStoreEpoch() === epoch;
}

/** The folder, tag or view open when something was asked for that opens in it (captureOpenFolder). */
export interface OpenFolder {
  /** Whether it is still the one open, however often its list is read again or searched meanwhile. */
  stillOpen: () => boolean;
  /**
   * Whether what loads is still what was asked for here. Opening another
   * folder, tag or login ended that (withoutListLeft, accountSwitchState): what
   * loads after it is the next one's. A folder that went away by itself,
   * deleted on another device, ended nothing.
   */
  ownsLoading: () => boolean;
}

export function captureOpenFolder(get: StoreGet): OpenFolder {
  const login = () => get().viewingAccountId ?? useAuthStore.getState().activeAccountId;
  const place = () => {
    // Every account's Scheduled has the one folder id, and its own scope.
    const { selectedMailbox, selectedKeyword, selectedKeywordAccountId, scheduledAccountScope } = get();
    // The folder behind a tag is not on screen, and changes without it.
    return JSON.stringify(selectedKeyword ? [login(), selectedKeyword, selectedKeywordAccountId] : [login(), selectedMailbox, scheduledAccountScope]);
  };
  const opened = place();
  const openedBy = login();
  const isSameView = captureViewToken(get);
  const stillOpen = () => place() === opened;
  // The view token alone doesn't tell: reading a merged view again counts it on.
  return { stillOpen, ownsLoading: () => stillOpen() || (isSameView() && login() === openedBy) };
}

/** `set` for an action's answer (setUntilSwitch). */
export const setForThisLogin: (set: StoreSet) => StoreSet = setUntilSwitch;
