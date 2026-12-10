import type { ShareChange, ShareChangeResult, ShareTarget } from "./share-batch";
import type { ShareKind } from "./share-rights";
import type { DownloadKind } from "@/lib/download-guard";
import type { ArchiveListResult, ArchiveQueryPage, RestoreResult } from "@/lib/recovery/archived-items";
import type { Attachment, Email, Mailbox, MailboxRights, StateChange, AccountStates, CollectionChanges, ShareNotification, BusyPeriod, CalendarParticipantIdentity, CalendarEventNotification, Thread, Identity, EmailAddress, ContactCard, AddressBook, AddressBookRights, VacationResponse, Calendar, CreateCalendarOptions, CalendarRights, CalendarEvent, CalendarEventFilter, CalendarTask, FileNode, FileNodeRights, Principal, PrincipalAvailability, PrincipalListing, ScheduledEmail, SendEmailResult, SharedAccount } from "./types";
import type { PushSubscription, EmailPushConfig } from "./core/push-subscriptions";
import type { JmapMethodCall, JmapResponse } from "./core/protocol";
import type { SieveScript, SieveCapabilities } from "./core/sieve";
import type { FileNameRules } from "@/lib/file-name-rules";
import type { SortLevel } from "@/lib/message-list-order";
import type { AccountInfo } from "./types";
import type { SearchSnippetResult } from "@/lib/search-snippet";
import type { StorageQuota } from "@/lib/quota";
import type { MessagePriority } from "@/lib/message-priority";

/** What a raw send asks of the mail server beyond its recipients (see SubmissionSendOptions in client.ts). */
export interface RawSubmissionOptions {
  requestDsn?: boolean;
  requireTls?: boolean;
}

/** What `migrateKeyword` managed to do. */
export interface KeywordMigration {
  /** Messages now carrying the new keyword. */
  migrated: number;
  /**
   * Messages the server refused to update for a reason other than being gone.
   * Those still carry the old keyword.
   */
  refused: number;
}

export interface KeywordInfo {
  id: string;
  name: string;
  color: string | null;
  total: number;
  unread: number;
  isProviderLabel: boolean;
  source: 'provider' | 'message';
}

export interface KeywordDiscoveryResult {
  keywords: Record<string, number>;
  labels: KeywordInfo[];
  scanned: number;
  total: number;
  complete: boolean;
}

/** One message for `importUploadedEmails`. */
export interface UploadedEmailImport {
  blobId: string;
  mailboxIds: Record<string, boolean>;
  keywords: Record<string, boolean>;
  receivedAt?: string;
}

export type UploadedEmailImportResult = { id: string } | { error: string; type?: string };

/** What `getBlobsAsBase64` brought back. */
export interface BlobBatch {
  /** Contents as base64 by blobId, for every blob the server returned. */
  data: Map<string, string>;
  /** Blobs left unfetched because a request failed; they can still be downloaded one by one. */
  failed: string[];
}

/**
 * Interface defining the public JMAP client contract.
 *
 * Both the real `JMAPClient` (network-backed) and `DemoJMAPClient`
 * (in-memory/browser-only) implement this interface so that stores
 * and UI code never need to know which one is active.
 */
export interface CalendarEventUpdateOptions {
  /**
   * Send `sequence` instead of stripping it with the other server-managed
   * fields. Only for a patch that creates a recurrence override and must carry
   * the series' sequence (see buildOccurrenceRsvpPatch), or a change of a
   * whole series that raises it (see withRaisedSequences).
   */
  keepSequence?: boolean;
}

export interface CalendarQueryOptions {
  /** Stops a query of several requests (a long range, several accounts) between them. */
  signal?: AbortSignal;
  /** queryAllCalendarEvents: only these accounts (a push named them as changed). */
  accountIds?: readonly string[];
}

/**
 * FileNode trees by account, shared by the copies of one paste so that each
 * account is read once rather than once per pasted item (see copyFileNode).
 * Start each paste with an empty map.
 */
export type FileNodeListings = Map<string, Promise<FileNode[]>>;
/** How a search request fetches its SearchSnippet/get highlights. */
export interface SearchRequestOptions {
  /**
   * Fetch the snippets in a follow-up request instead of chaining them onto
   * the search, and hand them back as `snippets`. For interactive searches,
   * where the list must not wait for the highlighting.
   */
  deferSnippets?: boolean;
  /**
   * For the search palette. It searches on every few keystrokes, so it keeps its
   * paging apart from the mail list's, and waits less for the local store.
   */
  palette?: boolean;
}

export interface SearchEmailsResult {
  emails: Email[];
  hasMore: boolean;
  total: number;
  /** Set only with `deferSnippets`, when the filter has a term to highlight. */
  snippets?: Promise<SearchSnippetResult[] | undefined>;
}

/** What stands behind a client (IJMAPClient.getClientKind). */
export type ClientKind = 'server' | 'demo';

/**
 * What a client may not offer (IJMAPClient.hasClientFeature):
 * - emailChanges: Email/changes deltas (getEmailChanges);
 * - listAttachments: attachment chips for list rows (getEmailAttachments);
 * - parseEmailBlob: opening a message from a file (parseEmailBlob).
 */
export type ClientFeature = 'emailChanges' | 'listAttachments' | 'parseEmailBlob';

export interface IJMAPClient {
  // ── Connection lifecycle ──────────────────────────────────────
  connect(): Promise<void>;
  disconnect(): void;
  reconnect(): Promise<void>;
  ping(): Promise<void>;

  // ── Session / auth accessors ──────────────────────────────────
  getServerUrl(): string;
  getAuthHeader(): string;
  updateAccessToken(token: string, expiresIn?: number): void;
  upgradeToBearer(accessToken: string, onRefresh?: () => Promise<string | null>): void;
  enableTotpReauth(basePassword: string, callback: () => Promise<string | null>): void;
  updateBasicAuth(newPassword: string): void;
  getAccountId(): string;
  getUsername(): string;
  /**
   * What stands behind the client: a JMAP server, or the demo's data in this
   * page (no session to keep, nothing to send to a network).
   */
  getClientKind(): ClientKind;
  /** Whether the client offers `feature`; without it the member answers as if there were nothing. */
  hasClientFeature(feature: ClientFeature): boolean;
  /** The password of a plain Basic session, or null (bearer, or a password that expires). */
  getBasicPassword(): string | null;
  /** Started from the session kept with the offline data, answering from this device only (#523). */
  isOfflineOnly(): boolean;
  /** The session resource, for offline mode to keep; null without one. */
  getSessionSnapshot(): unknown;
  /** A request only the server may answer (the outbox, which must see outages as outages). */
  requestNetworkOnly(methodCalls: JmapMethodCall[], using?: string[]): Promise<JmapResponse>;
  /** The account that holds the submissions of mail in `accountId`. */
  submissionAccountFor(accountId?: string): string;
  /** Whether the server reads keyword sort the other way; null until probed. */
  keywordSortInverted(accountId?: string): boolean | null;
  /** The login the server confirmed in the session (Session.username), if it named one. */
  getSessionUsername(): string | undefined;
  /** Whether the server expands recurrences with synthetic occurrence ids (probed once). */
  supportsSyntheticCalendarIds(): Promise<boolean>;

  // ── Capabilities ──────────────────────────────────────────────
  getCapabilities(): Record<string, unknown>;
  /** Whether the session advertises `capability`. */
  hasCapability(capability: string): boolean;
  /** Account-scoped session capability data; primary account by default. */
  getAccountCapability(capability: string, accountId?: string): unknown;
  hasAccountCapability(capability: string, accountId?: string): boolean;
  /** How the session describes an account; null when it doesn't list the id. */
  getAccountInfo(accountId: string): AccountInfo | null;
  /** Whether sender and subject sorted lists of the account keep the server's order (Stalwart 1.0). */
  keepsServerTextOrder(accountId?: string): boolean;
  /** FileNode naming rules the server publishes (Stalwart 0.16.6+), if any. */
  getFileNameRules(accountId?: string): FileNameRules | null;
  /** How deep a FileNode may sit (Stalwart 1.0: 64), or null for no limit. */
  getMaxFileNodeDepth(accountId?: string): number | null;
  getMaxSizeUpload(): number;
  /** RFC 8621 maxSizeAttachmentsPerEmail of the mail account (0 = unknown). */
  getMaxSizeAttachmentsPerEmail(): number;
  /** Calendars capability maxParticipantsPerEvent of the account (null = not advertised). */
  getMaxParticipantsPerEvent(accountId?: string): number | null;
  getMaxCallsInRequest(): number;
  getMaxObjectsInGet(): number;
  getMaxObjectsInSet(): number;
  /** RFC 8620 maxConcurrentRequests: API calls and downloads the server runs at once for the user. */
  getMaxConcurrentRequests(): number;
  getMaxDelayedSend(accountId?: string): number;
  hasDelayedSend(accountId?: string): boolean;
  getEventSourceUrl(): string | null;
  supportsEmailSubmission(): boolean;
  supportsQuota(): boolean;
  supportsVacationResponse(): boolean;
  /** Whether the user may use a capability's methods with an account (its accountCapabilities). */
  accountSupports(accountId: string, capability: string): boolean;
  supportsContacts(accountId?: string): boolean;
  supportsCalendars(accountId?: string): boolean;
  supportsSieve(): boolean;
  supportsFiles(accountId?: string): boolean;

  // ── Push / state ──────────────────────────────────────────────
  setupPushNotifications(): boolean;
  closePushNotifications(): void;
  /** Whether this client holds one of the tab's live event streams (vs. slow-polling or none). */
  hasSSEStream(): boolean;
  onConnectionChange(callback: (connected: boolean) => void): void;
  onRateLimit(callback: (rateLimited: boolean, retryAfterMs: number) => void): void;
  /**
   * The mail server itself answered 401 after a fresh try at signing in, with
   * `refusedForMs` since it first did with no good answer in between. Not called
   * for an outage, a proxy's page or a token renewal that failed.
   */
  onCredentialsRefused(callback: (refusedForMs: number) => void): void;
  /**
   * The mail server answered 403 for the session or the API itself, as Stalwart
   * does for an account deleted while signed in. The client sends nothing more.
   */
  onAccessRefused(callback: () => void): void;
  isAccessRefused(): boolean;
  isRateLimited(): boolean;
  getRateLimitRemainingMs(): number;
  onStateChange(callback: (change: StateChange) => void): void;
  getLastStates(): AccountStates;
  setLastStates(states: AccountStates): void;

  // ── PushSubscription (RFC 8620 §7.2) ───────────────────────────
  // Browser-driven Web Push setup: register a relay URL the JMAP server can
  // forward StateChange events to. Mobile uses the same primitives.
  // A refused object throws a jmapSetError carrying the SetError type
  // (`forbidden`, `overQuota`, `notFound`...); a refused method call throws a
  // plain jmapError, so callers can tell the two apart (isJmapSetError).
  /** Throws when the server can't be asked - never an empty list instead. */
  listPushSubscriptions(): Promise<PushSubscription[]>;
  createPushSubscription(params: {
    deviceClientId: string;
    url: string;
    types: string[];
    expires?: string;
    // Per-account delivery filter (draft-ietf-jmap-emailpush). Only sent when
    // the server advertises urn:ietf:params:jmap:emailpush.
    emailPush?: Record<string, EmailPushConfig>;
  }): Promise<string>;
  verifyPushSubscription(id: string, verificationCode: string): Promise<void>;
  updatePushSubscription(
    id: string,
    patch: { expires?: string; types?: string[]; emailPush?: Record<string, EmailPushConfig> | null },
  ): Promise<void>;
  destroyPushSubscription(id: string): Promise<void>;

  // ── Quota ─────────────────────────────────────────────────────
  getQuota(): Promise<StorageQuota | null>;

  // ── Mailboxes ─────────────────────────────────────────────────
  /**
   * One account's folders. The team notes folder of a team mailbox is left
   * out (lib/team-mailboxes/hidden-folders.ts) unless `includeHidden` is set:
   * only export, import and the team notes store ask for it.
   */
  getMailboxes(accountId?: string, options?: { includeHidden?: boolean }): Promise<Mailbox[]>;
  /** Every account's folders, without the team notes folders. */
  getAllMailboxes(): Promise<Mailbox[]>;
  /**
   * Raw JMAP ids of the folders left out of the lists for this account
   * (default: the primary account), for queries without a folder. Known once
   * the account's folders were fetched.
   */
  hiddenMailboxIds(accountId?: string): string[];

  // ── Team notes (lib/team-mailboxes); never answered from the device ──
  queryTeamNotes(accountId: string, filter: Record<string, unknown>, options: { limit: number; position?: number; properties: readonly string[] }): Promise<{ ids: string[]; list: Array<Record<string, unknown>>; total?: number; state?: string }>;
  getTeamNotes(accountId: string, ids: readonly string[], properties: readonly string[], options?: { text?: boolean }): Promise<{ list: Array<Record<string, unknown>>; state?: string; notFound: string[] }>;
  createTeamNote(accountId: string, email: Record<string, unknown>): Promise<{ id: string; threadId?: string }>;
  destroyTeamNote(accountId: string, id: string): Promise<void>;
  createTeamNotesFolder(accountId: string, name: string, shareWith: Record<string, MailboxRights> | null): Promise<string>;
  setMailboxShareWith(mailboxId: string, shareWith: Record<string, MailboxRights>, accountId?: string): Promise<void>;
  /**
   * getAllMailboxes plus the Mailbox collection state per account, so the
   * store can resolve a later push with Mailbox/changes (RFC 8620 §5.2)
   * instead of re-fetching every folder tree. Optional: clients without it
   * (demo) always take the full-refresh path.
   */
  getAllMailboxesWithState(): Promise<{ mailboxes: Mailbox[]; states: Record<string, string> }>;
  /** Mailbox/get restricted to `ids`, mapped like getAllMailboxes (delta patching). */
  getMailboxesByIds(ids: string[], accountId?: string): Promise<Mailbox[]>;
  /** Mailbox/changes since `sinceState`; null when the server cannot compute the delta. */
  getMailboxChanges(sinceState: string, accountId?: string, maxChanges?: number): Promise<CollectionChanges | null>;
  /** Email/changes since `sinceState`; null when the server cannot compute the delta. */
  getEmailChanges(sinceState: string, accountId?: string, maxChanges?: number): Promise<CollectionChanges | null>;
  createMailbox(name: string, parentId?: string, accountId?: string, options?: { role?: string }): Promise<Mailbox>;
  updateMailbox(mailboxId: string, changes: { name?: string; parentId?: string | null; role?: string | null; sortOrder?: number; isSubscribed?: boolean }, accountId?: string): Promise<void>;
  // Many folder updates in as few Mailbox/set calls as the server allows.
  // Refused folders don't stop the rest: returns their ids with the SetError type.
  updateMailboxes(updates: Record<string, { name?: string; parentId?: string | null; role?: string | null; sortOrder?: number }>, accountId?: string): Promise<Record<string, string>>;
  // `removeEmails` destroys the folder's messages too (onDestroyRemoveEmails,
  // RFC 8621 §2.5) instead of failing with mailboxHasEmail.
  deleteMailbox(mailboxId: string, accountId?: string, options?: { removeEmails?: boolean }): Promise<void>;
  // CalendarEventNotification (draft-ietf-jmap-calendars §7): invitations,
  // updates and cancellations made by other participants. Optional.
  getCalendarEventNotifications(): Promise<CalendarEventNotification[]>;
  destroyCalendarEventNotifications(ids: string[]): Promise<void>;
  // ParticipantIdentity (draft-ietf-jmap-calendars §6): the addresses the
  // user organises events as. Optional.
  getParticipantIdentities(): Promise<CalendarParticipantIdentity[]>;
  setDefaultParticipantIdentity(id: string): Promise<void>;
  // Free/busy (Principal/getAvailability, principals:availability). Optional.
  supportsAvailability(): boolean;
  mayGetAvailability(): Promise<boolean>;
  getPrincipalAvailability(principalId: string, utcStart: Date, utcEnd: Date): Promise<BusyPeriod[]>;
  getPrincipalsAvailability(principalIds: string[], utcStart: Date, utcEnd: Date): Promise<Record<string, PrincipalAvailability>>;
  // ShareNotification (RFC 9670 §3): who shared what with this user. Optional
  // (demo client).
  supportsShareNotifications(): boolean;
  getShareNotifications(): Promise<ShareNotification[]>;
  destroyShareNotifications(ids: string[]): Promise<void>;
  // Mailbox sharing (urn:ietf:params:jmap:mail:share). Optional: the demo
  // client has no principals to share with.
  supportsMailboxSharing(accountId?: string): boolean;
  getMailboxShareWith(mailboxId: string, accountId?: string): Promise<Record<string, MailboxRights> | null>;
  setMailboxShare(mailboxId: string, principalId: string, rights: MailboxRights | null, accountId?: string): Promise<void>;
  // Many items at once, for the Delegates page (lib/jmap/share-batch.ts). Optional (demo client).
  getShareTargets(include?: { calendars?: boolean; contacts?: boolean; files?: boolean }): Promise<{ targets: ShareTarget[]; failed: ShareKind[] }>;
  /** The server keeps "mark as read" and keywords as one folder right (Stalwart 1.0). */
  sharesSeenWithKeywords(accountId?: string): boolean;
  applyShareChanges(changes: ShareChange[]): Promise<ShareChangeResult[]>;
  findPrincipalByEmail(email: string): Promise<{ principal: Principal | null; status: "ok" | "forbidden" | "error"; directoryQueriesOff?: boolean }>;

  // ── Emails ────────────────────────────────────────────────────
  // `pinnedFirst` sorts emails carrying the $pinned keyword to the top
  // (server-side hasKeyword sort comparator, RFC 8621), then receivedAt desc.
  // `extraFilter` is an arbitrary JMAP FilterCondition/FilterOperator ANDed
  // into the view - used by the message-list category tabs (search-based).
  // `order` is the user's configured message-list order (#718), applied
  // server-side after pinned-first; see lib/message-list-order.ts.
  // `state` is the Email collection state the page was read at (RFC 8620
  // §5.1), when the client reports it; the store uses it for Email/changes.
  /**
   * A page of a view. `threadCounts` (message count per thread id) comes with
   * the page when the server answers the Thread/get chained onto it.
   */
  getEmails(mailboxId?: string, accountId?: string, limit?: number, position?: number, hasKeyword?: string, pinnedFirst?: boolean, extraFilter?: Record<string, unknown>, order?: SortLevel[]): Promise<{ emails: Email[]; hasMore: boolean; total: number; state?: string; threadCounts?: Record<string, number>; draftThreads?: Record<string, string> }>;
  /** Draft id -> thread id for the account's drafts (#1798). */
  getDraftThreads(accountId?: string): Promise<Record<string, string> | undefined>;
  /**
   * Sort properties the account's server advertises for Email/query
   * (`emailQuerySortOptions` in the mail capability, RFC 8621 §1.3), or null
   * when the server does not say. Used to grey out keyword-based ordering
   * criteria the server cannot honour.
   */
  getEmailQuerySortOptions(accountId?: string): string[] | null;
  getEmailsInMailbox(mailboxId: string): Promise<Email[]>;
  getEmail(emailId: string, accountId?: string): Promise<Email | null>;
  /**
   * An uploaded message (Email/parse) with what the reader shows. It is in no
   * folder: its id is the blobId, and it has no folders or keywords. Null when
   * the blob isn't a message. Throws when the server can't be asked.
   */
  parseEmailBlob(blobId: string, accountId?: string): Promise<Email | null>;
  getSomeEmails(emailsId: string[], accountId?: string): Promise<Email[]>
  /**
   * Attachment parts per email id for list-row chips, fetched lazily because
   * the server reads each full raw message to answer it (#1089). Optional:
   * clients whose list emails already carry `attachments` need not implement it.
   */
  getEmailAttachments(emailIds: string[], accountId?: string): Promise<Map<string, Attachment[]>>;
  /**
   * Total / unread message counts per tag id. `accountId` scopes the count to
   * a group/shared account reached through this client (defaults to the
   * client's own account); the store sums it over every account a tag view
   * spans (#1038). A message filed only in `excludeMailboxIds` (the account's
   * Trash and Junk, which the tag view leaves out, #1156) is not counted.
   */
  getTagCounts(tagIds: string[], accountId?: string, excludeMailboxIds?: string[]): Promise<Record<string, { total: number; unread: number }>>;
  /**
   * Enumerate account keywords for extensions. Servers supporting Keyword/get
   * can return exact counts and provider-label metadata; other servers use the
   * bounded scan.
   */
  getKeywords(options?: {
    limit?: number;
    onProgress?: (scanned: number, total: number) => void;
    signal?: AbortSignal;
  }): Promise<KeywordDiscoveryResult>;
  /**
   * Every keyword currently set on the account's messages and how many of the
   * walked messages carry it, found by walking the message list - JMAP offers no
   * way to ask for the keywords in use. `complete` is false when `limit` (or an
   * abort) ended the walk early, which also makes every count a floor.
   */
  discoverKeywords(options?: {
    limit?: number;
    onProgress?: (scanned: number, total: number) => void;
    signal?: AbortSignal;
    /** Another account of this login, e.g. a group account (default: the own one). */
    accountId?: string;
  }): Promise<{ keywords: Record<string, number>; scanned: number; total: number; complete: boolean }>;
  /** Per-tab unread counts for message-list category tabs (filter = resolved tab fragment, null = unfiltered). */
  getCategoryUnreadCounts(mailboxId: string, tabs: Array<{ id: string; filter: Record<string, unknown> | null }>, accountId?: string): Promise<Record<string, number>>;
  searchEmails(query: string, mailboxId?: string, accountId?: string, limit?: number, position?: number, options?: SearchRequestOptions): Promise<SearchEmailsResult>;
  advancedSearchEmails(
    filter: Record<string, unknown>,
    accountId?: string,
    limit?: number,
    position?: number,
    options?: SearchRequestOptions,
  ): Promise<SearchEmailsResult>;
  /**
   * Lean recipient search for compose autocomplete ("search the server" action):
   * finds messages in `sentMailboxId` whose to/cc matches `query` and returns
   * only the matching addresses (fetches just the `to`/`cc` properties - no
   * bodies or attachments), deduped.
   */
  searchSentRecipients(query: string, sentMailboxId: string, accountId?: string, limit?: number): Promise<Array<{ name: string; email: string }>>;
  /**
   * Only the named properties (e.g. `header:List-Id:asText`) of the given
   * messages, plus their `id`. Nothing is namespaced: ids stay as the server
   * has them.
   */
  getEmailFields(emailIds: string[], properties: string[], accountId?: string): Promise<Array<Record<string, unknown>>>;
  /**
   * Every message matching `filter`, newest first, with only the named
   * properties plus `id`. Pages through the whole result up to `limit`
   * (default 10000).
   */
  queryEmailFields(
    filter: Record<string, unknown>,
    properties: string[],
    accountId?: string,
    limit?: number,
    /** `transfer`: a mail export's own request (a 429 doesn't pause the rest of the client). */
    opts?: { transfer?: boolean },
  ): Promise<Array<Record<string, unknown>>>;

  // ── Email mutations ───────────────────────────────────────────
  markAsRead(emailId: string, read?: boolean, accountId?: string): Promise<void>;
  batchMarkAsRead(emailIds: string[], read?: boolean, accountId?: string): Promise<void>;
  toggleStar(emailId: string, starred: boolean, accountId?: string): Promise<void>;
  updateEmailKeywords(emailId: string, keywords: Record<string, boolean>, accountId?: string): Promise<void>;
  setKeyword(emailId: string, keyword: string, accountId?: string): Promise<void>;
  removeKeyword(emailId: string, keyword: string, accountId?: string): Promise<void>;
  /** Apply one `keywords/<name>` patch fragment (true=add, null=remove) to many messages in a single Email/set. */
  batchUpdateKeywords(emailIds: string[], patch: Record<string, boolean | null>, accountId?: string): Promise<void>;
  /**
   * Rewrite one keyword to another on every message that carries it, in
   * batches. Fails outright only when the server refuses the whole call;
   * per-message refusals are reported in the result, since the messages
   * migrated alongside them stay migrated.
   */
  migrateKeyword(oldKeyword: string, newKeyword: string): Promise<KeywordMigration>;
  deleteEmail(emailId: string, accountId?: string): Promise<void>;
  moveToTrash(emailId: string, trashMailboxId: string, accountId?: string, markAsRead?: boolean): Promise<void>;
  /** Resolves only when every ID is destroyed; IncompleteDeleteError carries partial confirmations. */
  batchDeleteEmails(emailIds: string[], accountId?: string): Promise<void>;
  batchMoveEmails(emailIds: string[], toMailboxId: string, accountId?: string, markAsRead?: boolean): Promise<void>;
  batchArchiveEmails(
    emails: Array<{ id: string; receivedAt: string }>,
    archiveMailboxId: string,
    mode: 'single' | 'year' | 'month',
    existingMailboxes: Mailbox[],
    accountId?: string,
  ): Promise<void>;
  moveEmail(emailId: string, toMailboxId: string, accountId?: string): Promise<void>;
  /**
   * Put a message in one more mailbox and leave it in the ones it is in (a
   * `mailboxIds/<id>: true` patch).
   */
  addEmailToMailbox(emailId: string, mailboxId: string, accountId?: string): Promise<void>;
  /**
   * Take messages out of one mailbox and leave every other mailbox they are
   * in alone (a `mailboxIds/<id>: null` patch). A message must stay in at
   * least one mailbox, so the server refuses this for a message only in it.
   */
  removeEmailsFromMailbox(emailIds: string[], mailboxId: string, accountId?: string): Promise<void>;
  /**
   * Put messages back where they were before a move, delete to Trash,
   * archive or "remove from folder": each one's whole `mailboxIds`, and its
   * read state when `seen` is given. Backs the toasts' Undo.
   */
  restoreEmails(emails: Array<{ id: string; mailboxIds: Record<string, boolean>; seen?: boolean }>, accountId?: string): Promise<void>;
  emptyMailbox(mailboxId: string, accountId?: string): Promise<number>;
  moveMailboxContents(fromMailboxId: string, toMailboxId: string, accountId?: string, markAsRead?: boolean): Promise<number>;
  markMailboxAsRead(mailboxId: string, accountId?: string): Promise<number>;
  markAllAsRead(excludeMailboxIds?: string[], accountId?: string): Promise<number>;
  /** `keywords`: more keywords set with the move ($phishing). */
  markAsSpam(emailId: string, accountId?: string, markAsRead?: boolean, keywords?: string[]): Promise<void>;
  /** `clearKeywords`: more keywords removed with the move back ($phishing). */
  undoSpam(emailId: string, originalMailboxId: string, accountId?: string, clearKeywords?: string[]): Promise<void>;

  // ── Threads ───────────────────────────────────────────────────
  getThread(threadId: string, accountId?: string): Promise<Thread | null>;
  getThreads(threadIds: string[], accountId?: string): Promise<Thread[]>;
  /** `newest`: only that many of the thread's newest messages are fetched (Thread/get lists them oldest first). */
  getThreadEmails(threadId: string, accountId?: string, options?: { newest?: number }): Promise<Email[]>;

  // ── Compose / Send ────────────────────────────────────────────
  createDraft(
    to: string[],
    subject: string,
    body: string,
    cc?: string[],
    bcc?: string[],
    identityId?: string,
    fromEmail?: string,
    draftId?: string,
    attachments?: Array<{ blobId: string; name: string; type: string; size: number; disposition?: 'attachment' | 'inline'; cid?: string }>,
    fromName?: string,
    htmlBody?: string,
    inReplyTo?: string[],
    references?: string[],
    /**
     * `priority`: Importance / X-Priority headers, so a re-opened draft keeps
     * its priority (#970). `accountId`: the account to save the draft in
     * (default: the account that owns the From identity, see
     * resolveSendAccountId). `previousDraftAccountId`: where `draftId` lives,
     * so the replaced version is destroyed there (default: the primary
     * account). Draft ids are only unique within one account.
     * `classification`: the label choice (an id, null for none) kept in
     * X-Bulwark-Label.
     */
    options?: { priority?: MessagePriority; accountId?: string; previousDraftAccountId?: string; classification?: string | null; keywords?: string[] },
  ): Promise<string>;

  /**
   * The account a message From `fromEmail` is created, submitted and filed in:
   * a group/shared account that owns an identity for the address, else the
   * primary account (#1090). Optional: without it drafts stay in the primary
   * account.
   */
  resolveSendAccountId(fromEmail?: string): Promise<string>;

  sendEmail(
    to: string[],
    subject: string,
    body: string,
    cc?: string[],
    bcc?: string[],
    identityId?: string,
    fromEmail?: string,
    draftId?: string,
    fromName?: string,
    htmlBody?: string,
    attachments?: Array<{ blobId: string; name: string; type: string; size: number; disposition?: 'attachment' | 'inline'; cid?: string }>,
    inReplyTo?: string[],
    references?: string[],
    delayedUntil?: string,
    // The SMTP MAIL FROM wanted instead of the identity's address (a From
    // override). Sent through the identity that owns it when there is one;
    // a server that refuses it gets the identity's address instead.
    envelopeMailFrom?: string,
    // requestDsn / requireTls map to RFC 3461 / RFC 8689 envelope parameters
    // and need the matching `submissionExtensions` entry (see
    // supportsSubmissionExtension).
    // `draftAccountId`: the account `draftId` lives in, so the sent draft is
    // destroyed there (default: the primary account). `noSentCopy`: no copy
    // stays in Sent (a phishing report).
    options?: { requestReadReceipt?: boolean; requestDsn?: boolean; requireTls?: boolean; priority?: MessagePriority; headers?: Record<string, string>; draftAccountId?: string; noSentCopy?: boolean; labelHeaders?: Record<string, string>; keywords?: string[] },
  ): Promise<SendEmailResult>;
  /** Whether the submission account advertises an SMTP extension ("DSN", "REQUIRETLS", …). */
  supportsSubmissionExtension(extension: string, accountId?: string): boolean;

  importEmail(
    blobId: string,
    mailboxIds: Record<string, boolean>,
    keywords?: Record<string, boolean>,
    accountId?: string,
  ): Promise<string | null>;

  sendReadReceipt(params: {
    to: string;
    fromEmail: string;
    fromName?: string;
    identityId: string;
    originalMessageId?: string | string[];
    originalSubject?: string;
    originalRecipient?: string;
    automatic?: boolean;
    accountId?: string;
    subject?: string;
    humanText?: string;
  }): Promise<void>;

  sendRawEmail(blob: Blob, identityId: string, sentMailboxId: string, draftMailboxId?: string, delayedUntil?: string, envelopeRecipients?: string[], existingCopyId?: string, submission?: RawSubmissionOptions): Promise<SendEmailResult>;
  submitRawEmail(blob: Blob, identityId: string, delayedUntil?: string, envelopeRecipients?: string[], existingCopyId?: string, submission?: RawSubmissionOptions): Promise<SendEmailResult>;
  getScheduledEmails(limit?: number, position?: number): Promise<{ emails: ScheduledEmail[]; hasMore: boolean; total: number; totalByAccount?: Record<string, number>; nextPosition: number }>;
  /** Cancels a pending submission, then destroys its record. */
  cancelEmailSubmission(submissionId: string, accountId?: string): Promise<void>;
  rescheduleEmailSubmission(submissionId: string, emailId: string, identityId: string, delayedUntil: string, accountId?: string): Promise<SendEmailResult>;
  /**
   * Destroys EmailSubmission records, which never stops their delivery - but
   * a pending one could no longer be cancelled, so only pass records that
   * can't be. Resolves with the ids destroyed; never rejects.
   */
  destroyEmailSubmissions(ids: string[], accountId?: string): Promise<string[]>;
  /**
   * Destroys the canceled and delivered submission records of every
   * submission account, at most once per account every few minutes unless
   * `force` is set. Resolves with the number destroyed; never rejects.
   */
  pruneEmailSubmissions(options?: { force?: boolean }): Promise<number>;
  /**
   * `sentMailboxId` is accepted for backwards compatibility but ignored: the
   * message is placed in Drafts only. `accountId` is the account the message
   * lives in (a group or shared one for mail sent from its identity), and
   * `draftMailboxId` must be that account's Drafts.
   */
  restoreEmailToDraft(emailId: string, draftMailboxId: string, sentMailboxId?: string, accountId?: string): Promise<void>;

  sendImipReply(opts: {
    organizerEmail: string;
    organizerName?: string;
    attendeeEmail: string;
    attendeeName?: string;
    uid: string;
    summary?: string;
    dtStart?: string;
    dtEnd?: string;
    timeZone?: string;
    isAllDay?: boolean;
    sequence?: number;
    status: 'ACCEPTED' | 'TENTATIVE' | 'DECLINED';
    identityId?: string;
  }): Promise<void>;

  sendImipInvitation(event: CalendarEvent): Promise<void>;
  sendImipCancellation(event: CalendarEvent): Promise<void>;

  // ── Blobs ─────────────────────────────────────────────────────
  uploadBlob(
    file: File,
    optsOrAccountId?:
      | string
      | {
          accountId?: string;
          onProgress?: (loaded: number, total: number) => void;
          signal?: AbortSignal;
          noHold?: boolean;
        },
  ): Promise<{ blobId: string; size: number; type: string }>;
  getBlobDownloadUrl(blobId: string, name?: string, type?: string, accountId?: string): string;
  fetchBlob(blobId: string, name?: string, type?: string, accountId?: string): Promise<Blob>;
  fetchBlobAsObjectUrl(blobId: string, name?: string, type?: string, accountId?: string): Promise<string>;
  fetchBlobArrayBuffer(blobId: string, name?: string, type?: string, accountId?: string, rangeHeader?: number): Promise<ArrayBuffer>;
  /**
   * Many blobs at once through Blob/get (RFC 9404), for exports; null when
   * the session doesn't advertise the blob capability.
   */
  getBlobsAsBase64(blobIds: string[], accountId?: string, options?: { sized?: boolean }): Promise<BlobBatch | null>;
  /**
   * One blob for a mail export, outside the client-wide rate limit: a 429
   * throws RateLimitError for the export to wait on, instead of pausing
   * every other request.
   */
  fetchBlobForTransfer(blobId: string, accountId: string | undefined, signal?: AbortSignal): Promise<Uint8Array>;
  /** Saves a blob as a download, unless the account's device policy forbids `kind` (default `attachment`). */
  downloadBlob(blobId: string, name?: string, type?: string, accountId?: string, options?: { kind?: DownloadKind }): Promise<void>;

  // ── Identities ────────────────────────────────────────────────
  getIdentities(): Promise<Identity[]>;
  createIdentity(
    name: string,
    email: string,
    replyTo?: EmailAddress[] | null,
    bcc?: EmailAddress[] | null,
    textSignature?: string | null,
    htmlSignature?: string | null,
  ): Promise<Identity>;
  updateIdentity(
    identityId: string,
    updates: {
      name?: string | null;
      replyTo?: EmailAddress[] | null;
      bcc?: EmailAddress[] | null;
      textSignature?: string | null;
      htmlSignature?: string | null;
    },
  ): Promise<void>;
  deleteIdentity(identityId: string): Promise<void>;

  // ── Vacation ──────────────────────────────────────────────────
  getVacationResponse(accountId?: string): Promise<VacationResponse>;
  setVacationResponse(updates: Partial<VacationResponse>, accountId?: string): Promise<void>;

  // ── Contacts ──────────────────────────────────────────────────
  getContactsAccountId(): string;
  getAddressBooks(options?: { throwOnError?: boolean }): Promise<AddressBook[]>;
  getAllAddressBooks(): Promise<AddressBook[]>;
  createAddressBook(name: string): Promise<AddressBook>;
  updateAddressBook(addressBookId: string, updates: Partial<AddressBook>, targetAccountId?: string): Promise<void>;
  setDefaultAddressBook(addressBookId: string, targetAccountId?: string): Promise<void>;
  deleteAddressBook(addressBookId: string, targetAccountId?: string, options?: { removeContents?: boolean }): Promise<void>;
  getContacts(addressBookId?: string, options?: { throwOnError?: boolean }): Promise<ContactCard[]>;
  getAllContacts(): Promise<ContactCard[]>;
  getContact(contactId: string, accountId?: string): Promise<ContactCard | null>;
  createContact(contact: Partial<ContactCard>, targetAccountId?: string): Promise<ContactCard>;
  updateContact(contactId: string, updates: Partial<ContactCard>, targetAccountId?: string): Promise<void>;
  deleteContact(contactId: string, targetAccountId?: string): Promise<void>;
  /** Whether ContactCard/set in the account takes media entries that carry a blobId (Stalwart 1.0). */
  supportsContactBlobMedia(accountId?: string): boolean;
  /** The account refused a blobId in media: supportsContactBlobMedia answers false from now on. */
  rejectContactBlobMedia(accountId?: string): void;
  searchContacts(query: string): Promise<ContactCard[]>;

  // ── Calendars ─────────────────────────────────────────────────
  getCalendarsAccountId(): string;
  /** Whether CalendarEvent/set in the account keeps links that carry a blobId, so files can be attached (Stalwart 1.0). */
  supportsCalendarBlobLinks(accountId?: string): boolean;
  getCalendars(): Promise<Calendar[]>;
  getAllCalendars(): Promise<Calendar[]>;
  getAllCalendarsWithFailures(): Promise<{ calendars: Calendar[]; failedAccountIds: string[] }>;
  createCalendar(calendar: Partial<Calendar>, targetAccountId?: string, options?: CreateCalendarOptions): Promise<Calendar>;
  updateCalendar(calendarId: string, updates: Partial<Calendar>, targetAccountId?: string): Promise<void>;
  setDefaultCalendar(calendarId: string, targetAccountId?: string): Promise<void>;
  deleteCalendar(calendarId: string, targetAccountId?: string): Promise<void>;
  getCalendarEvents(calendarIds?: string[], targetAccountId?: string): Promise<CalendarEvent[]>;
  getCalendarEvent(id: string, targetAccountId?: string): Promise<CalendarEvent | null>;
  createCalendarEvent(event: Partial<CalendarEvent>, sendSchedulingMessages?: boolean, targetAccountId?: string): Promise<CalendarEvent>;
  batchCreateCalendarEvents(events: Partial<CalendarEvent>[], targetAccountId?: string, sendSchedulingMessages?: boolean): Promise<{ created: CalendarEvent[]; failed: string[]; notCreated: Record<string, { type?: string; description?: string }> }>;
  updateCalendarEvent(
    eventId: string,
    updates: Partial<CalendarEvent>,
    sendSchedulingMessages?: boolean,
    targetAccountId?: string,
    options?: CalendarEventUpdateOptions,
  ): Promise<void>;
  deleteCalendarEvent(eventId: string, sendSchedulingMessages?: boolean, targetAccountId?: string): Promise<void>;
  /** Whether the last request was answered from this device instead of the server. */
  answeredFromDevice(): boolean;
  batchDeleteCalendarEvents(eventIds: string[], targetAccountId?: string): Promise<{ destroyed: string[]; notDestroyed: Record<string, { type?: string; description?: string }> }>;
  queryCalendarEvents(filter: CalendarEventFilter, sort?: Array<{ property: string; isAscending: boolean }>, limit?: number, targetAccountId?: string, options?: CalendarQueryOptions): Promise<CalendarEvent[]>;
  queryAllCalendarEvents(filter: CalendarEventFilter, sort?: Array<{ property: string; isAscending: boolean }>, limit?: number, options?: CalendarQueryOptions): Promise<CalendarEvent[]>;
  parseCalendarEvents(accountId: string, blobId: string): Promise<Partial<CalendarEvent>[]>;

  // ── Calendar Tasks ────────────────────────────────────────────
  getCalendarTasks(calendarIds?: string[], targetAccountId?: string): Promise<CalendarTask[]>;
  getCalendarTask(taskId: string, targetAccountId?: string): Promise<CalendarTask | null>;
  createCalendarTask(task: Partial<CalendarTask>, targetAccountId?: string): Promise<CalendarTask>;
  /** Resolves to the task's id afterwards; it changes when the task moves to another account. */
  updateCalendarTask(taskId: string, updates: Partial<CalendarTask>, targetAccountId?: string): Promise<string>;
  deleteCalendarTask(taskId: string, targetAccountId?: string): Promise<void>;

  // ── Sharing (RFC 9670 Principals) ─────────────────────────────
  supportsPrincipals(): boolean;
  /** Errors are logged and yield [] unless `throwOnError` (PrincipalsRequestError). */
  getPrincipals(targetAccountId?: string, options?: { throwOnError?: boolean }): Promise<Principal[]>;
  // The same list with how complete it is. Optional (demo client).
  listPrincipals(targetAccountId?: string, options?: { throwOnError?: boolean }): Promise<PrincipalListing>;
  /** Principal type by id ("individual", "group"); null when unknown. Optional (demo client). */
  getPrincipalTypes(ids: string[]): Promise<Record<string, string> | null>;
  /** The principals behind accounts (who owns a shared calendar); missing ids are left out. Optional (demo client). */
  getAccountOwners(ids: string[]): Promise<Record<string, Principal>>;
  // Bulwark data in Inbox metadata (lib/jmap/bulwark-metadata.ts). Optional (demo client).
  supportsBulwarkMetadata(accountId?: string): boolean;
  getBulwarkMetadata(accountId?: string, options?: { private?: boolean }): Promise<Record<string, unknown> | null>;
  setBulwarkMetadata(accountId: string | undefined, key: string, value: unknown, options?: { private?: boolean }): Promise<void>;
  advertisesBulwarkMetadata(accountId?: string): boolean;
  patchBulwarkMetadata(accountId: string | undefined, key: string, patches: Array<{ path: string[]; value: unknown }>): Promise<{ newState?: string }>;
  advertisesPrivateBulwarkMetadata(accountId?: string): boolean;
  updateBulwarkMetadata(accountId: string | undefined, changes: Array<{ key: string; member?: string; value: unknown }>, options?: { private?: boolean }): Promise<{ newState?: string }>;
  setCalendarShare(calendarId: string, principalId: string, rights: CalendarRights | null, targetAccountId?: string): Promise<void>;
  setAddressBookShare(addressBookId: string, principalId: string, rights: AddressBookRights | null, targetAccountId?: string): Promise<void>;
  setFileNodeShare(fileNodeId: string, principalId: string, rights: FileNodeRights | null, targetAccountId?: string): Promise<void>;

  // ── Accounts (primary + shared/group) ────────────────────────
  getSharedAccounts(): SharedAccount[];

  // ── Sieve / Filters ──────────────────────────────────────────
  getSieveAccountId(): string;
  getSieveAccounts(): { id: string; name: string; isPrimary: boolean }[];
  getSieveCapabilities(accountId?: string): SieveCapabilities | null;
  getSieveScripts(accountId?: string): Promise<SieveScript[]>;
  getSieveScriptContent(blobId: string, accountId?: string): Promise<string>;
  createSieveScript(name: string, content: string, activate?: boolean, accountId?: string): Promise<SieveScript>;
  updateSieveScript(scriptId: string, content: string, activate?: boolean, accountId?: string): Promise<void>;
  deleteSieveScript(scriptId: string, accountId?: string): Promise<void>;
  activateSieveScript(scriptId: string, accountId?: string): Promise<void>;
  /** Leave the account with no active script. */
  deactivateSieveScript(accountId?: string): Promise<void>;
  validateSieveScript(content: string, accountId?: string): Promise<{ isValid: boolean; errors?: string[] }>;

  // ── Files (WebDAV / FileNode) ─────────────────────────────────
  getFilesAccountId(): string;
  probeFileNodeSupport(): Promise<boolean>;
  listFileNodes(parentId: string | null): Promise<FileNode[]>;
  listAllFileNodes(): Promise<FileNode[]>;
  listAllFileNodesAcrossAccounts(): Promise<FileNode[]>;
  getFileNodes(ids: string[] | null, properties?: string[]): Promise<FileNode[]>;
  createFileDirectory(name: string, parentId: string | null): Promise<FileNode>;
  createFileNode(name: string, blobId: string, type: string, size: number, parentId: string | null): Promise<FileNode>;
  /**
   * Blob/copy (RFC 8620 §6.3): copies blobs from one account of this session
   * into another, on the server. Returns the new id of each copied blob;
   * throws when one was not copied.
   */
  copyBlobs(fromAccountId: string, blobIds: string[], toAccountId: string): Promise<Record<string, string>>;
  updateFileNode(id: string, updates: Partial<Pick<FileNode, 'name' | 'parentId'>>): Promise<void>;
  /**
   * Point a file at new content (a blob already uploaded): same node, same
   * name and place, new blob. The server stamps `modified`. Throws when
   * refused.
   */
  replaceFileNodeBlob(id: string, blobId: string): Promise<void>;
  updateFileNodes(updates: Record<string, Partial<Pick<FileNode, 'name' | 'parentId'>>>): Promise<{ updated: string[]; notUpdated: Record<string, string> }>;
  destroyFileNodes(ids: string[]): Promise<{ destroyed: string[]; notDestroyed: string[] }>;
  copyFileNode(id: string, newName: string, parentId: string | null, listings?: FileNodeListings): Promise<FileNode>;

  // ── S/MIME raw-email helpers ──────────────────────────────────
  /**
   * Upload a raw message and import it (Email/import). `receivedAt` keeps the
   * original date when a message is carried over from another account;
   * without it the server stamps the import time.
   */
  importRawEmail(blob: Blob, mailboxIds: Record<string, boolean>, keywords?: Record<string, boolean>, accountId?: string, receivedAt?: string): Promise<string>;
  /**
   * Email/import of several uploaded messages in one request (the mail
   * import). One result per entry, in order: the new id or the server's error.
   */
  importUploadedEmails(entries: UploadedEmailImport[], accountId?: string): Promise<UploadedEmailImportResult[]>;
  submitEmail(emailId: string, identityId: string): Promise<void>;
  /**
   * Server-side move of one email across accounts reachable through THIS client
   * (JMAP `Email/copy` + destroy-original). Used for delegated/shared folders,
   * where the two accounts share a client but a client can't stage a blob in a
   * delegated account (so the blob copy+import path doesn't work). Returns the
   * new email id in the destination account. `keepOriginal` makes it a plain
   * copy: the source message is left where it is.
   */
  copyEmailAcrossAccounts(emailId: string, fromAccountId: string, toAccountId: string, destMailboxId: string, options?: { keepOriginal?: boolean }): Promise<string>;

  // Recover deleted items: Stalwart Enterprise's archive (lib/recovery/archived-items.ts). Optional (demo client).
  /** Whether the account is on Stalwart at all; says nothing about the license. */
  advertisesArchivedItems(accountId?: string): boolean;
  /** One page of x:ArchivedItem/query (newest first) in a request of its own; throws with the JMAP error type (`forbidden` without a license). */
  queryArchivedItemIds(accountId?: string, options?: { position?: number; limit?: number; calculateTotal?: boolean }): Promise<ArchiveQueryPage>;
  /** The account's deleted messages inside the days window, in pages, with where "Show older" goes on. Throws like queryArchivedItemIds. */
  listArchivedEmails(accountId?: string, options?: { days?: number; startPosition?: number }): Promise<ArchiveListResult>;
  /** Whether at least one deleted message is inside the days window (the Trash link). Throws like queryArchivedItemIds. */
  hasArchivedEmail(accountId?: string, options?: { days?: number }): Promise<boolean>;
  /** Asks the server to put these messages back in the Inbox; every id gets a result, nothing throws. */
  restoreArchivedItems(ids: string[], accountId?: string): Promise<RestoreResult[]>;
}
