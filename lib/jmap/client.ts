import { invoke, call, type SetMethod } from "./core/batch";
import { recordJmapCall, reportJmapFailure } from "@/lib/error-reporting/client";
import { getDesktopBridge } from '@/lib/desktop/bridge';
import { onConnectionsReset } from '@/lib/desktop/connections-reset';
import { desktopJmapBase, desktopJmapOrigin, isDesktopProxiedServer, withDesktopBlobType } from '@/lib/desktop/jmap-route';
import { type BulwarkMetadataChange } from "./bulwark-metadata";
import { downloadAllowed, saveBlobAs, type DownloadKind } from "@/lib/download-guard";
import type { Attachment, Email, Mailbox, MailboxRights, CollectionChanges, ShareNotification, BusyPeriod, CalendarParticipantIdentity, CalendarEventNotification, Thread, Identity, EmailAddress, ContactCard, AddressBook, AddressBookRights, VacationResponse, Calendar, CalendarRights, CalendarEvent, CalendarEventFilter, CalendarTask, CreateCalendarOptions, FileNode, FileNodeRights, Principal, PrincipalAvailability, PrincipalListing, ScheduledEmail, SendEmailResult, SharedAccount } from "./types";
import type { PushSubscription } from "./core/push-subscriptions";
import type { SieveScript, SieveCapabilities } from "./core/sieve";
import type { ClientKind, CalendarEventUpdateOptions, CalendarQueryOptions, FileNodeListings, IJMAPClient, KeywordDiscoveryResult, KeywordMigration, SearchEmailsResult, SearchRequestOptions, UploadedEmailImport, UploadedEmailImportResult } from "./client-interface";
import { FirstTouchGate } from "./first-touch-gate";
import { debug } from "@/lib/debug";
import { type ShareChange, type ShareChangeResult, type ShareTarget } from "./share-batch";
import type { ShareKind } from "./share-rights";
import { type ArchiveListResult, type ArchiveQueryPage, type RestoreResult } from "@/lib/recovery/archived-items";
import { JmapCore } from "./core/client";
import type { JmapCoreHooks, PageLifecycle } from "./core/session";
import type { ClientHost } from "./client-host";
import { IdentitySteps } from "./identity-calls";
import { PrincipalSteps } from "./principal-calls";
import { AddressBookSteps } from "./address-books";
import { ArchivedItemSteps } from "./archived-items";
import { TeamNoteSteps } from "./team-notes";
import { MetadataSteps } from "./metadata";
import { ImipSteps } from "./imip-sending";
import { MessageWriteSteps } from "./mail-writes";
import { KeywordSteps } from "./mail-keywords";
import { MailSearchSteps } from "./mail-search";
import { MailListSteps } from "./mail-lists";
import { MailboxSteps } from "./mailboxes";
import { FileSteps } from "./files";
import { ShareSteps } from "./shares";
import { CalendarSteps } from "./calendars";
import { SubmissionSteps } from "./submission";
import * as sieve from "./core/sieve";
import * as quota from "./core/quota";
import * as pushSubscriptions from "./core/push-subscriptions";
import { type JmapSession } from "./core/protocol";
import { answerAt, resultOf } from "./core/calls";

import { type FileNameRules } from "@/lib/file-name-rules";
import { type SortLevel } from "@/lib/message-list-order";
import type { AccountInfo } from "./types";
import { offlineInterceptor } from "./offline-hooks";
import { toInertBlob } from "@/lib/file-preview";
import { IS_LITE_STALWART } from "@/lib/lite";
import { toStorageQuota, type StorageQuota } from "@/lib/quota";
import { type MessagePriority } from "@/lib/message-priority";
import { type CalendarSetError } from "./calendar-wire";
import { type SubmissionSendOptions } from "./email-submission";

/**
 * How the core reaches the server from this app: the desktop shell's route
 * to plain http servers, Lite's credentials mode, error reports, offline
 * mode, and the first-touch gate.
 */
function bulwarkHooks(): JmapCoreHooks {
  // Serialises the first calendar/contacts request per account so Stalwart's
  // lazy default-calendar/address-book creation can't run twice (#907).
  const firstTouchGate = new FirstTouchGate();
  return {
    // In the Lite bundle served by Stalwart the page and JMAP share an origin,
    // so the default (`same-origin`) lets the browser act on Stalwart's
    // `WWW-Authenticate: Basic` challenge: an expired access token makes
    // Safari show its native login dialog before the 401 reaches the
    // refresh-and-retry code. With credentials omitted the Fetch standard
    // forbids that prompt (#1396). The regular build keeps the default: a
    // same-origin JMAP server behind a cookie-gated proxy (Pangolin,
    // Authelia) needs the cookie sent.
    credentials: IS_LITE_STALWART ? 'omit' : undefined,
    discoveryBase: desktopJmapBase,
    sessionOrigin: desktopJmapOrigin,
    // A download or upload origin of its own needs the CORS headers the
    // desktop app adds for this account's servers.
    onSession: (serverUrl, urls) => getDesktopBridge()?.servers?.noteSession(serverUrl, urls),
    // A plain http server in the desktop app shares the app's own origin, on
    // http/1.1 and six sockets, with every window. Push streams pinning those
    // would stall the app, so these accounts poll.
    pushStreamAllowed: (serverUrl) => !isDesktopProxiedServer(serverUrl),
    onConnectionsReset,
    recordCall: recordJmapCall,
    reportFailure: reportJmapFailure,
    interceptor: offlineInterceptor,
    gate: (methodCalls, send) => firstTouchGate.run(methodCalls, send),
    log: (level, message, ...details) => level === 'debug' ? debug.warn('jmap', message, ...details) : console[level](message, ...details),
    blobType: withDesktopBlobType,
    // The largest contact photo Stalwart 1.0 takes by default (maxMediaSize).
    largestBlobBytes: 2 * 1024 * 1024,
    page: BROWSER_PAGE,
    // The toast host (components/providers) shows the wait.
    onRateLimitBlocked: (retryAfterMs) => {
      if (typeof window === 'undefined') return;
      window.dispatchEvent(new CustomEvent('bulwark:rate-limit-blocked', { detail: { retryAfterMs } }));
    },
    // Stalwart answers a login without its second factor with 402. Older
    // releases titled it "TOTP code required", later ones "MFA code
    // required": either asks for the code.
    sessionError: async (response) => {
      if (response.status !== 402) return null;
      try {
        const body = await response.json();
        const title = body?.title?.toLowerCase() ?? '';
        if (title.includes('totp') || title.includes('mfa')) return new Error('TOTP_REQUIRED');
      } catch {
        // Not a problem document: the generic error.
      }
      return null;
    },
  };
}

/** The browser page, when there is one: visibility and the network coming back. */
const BROWSER_PAGE: PageLifecycle = {
  isHidden: () => typeof document !== 'undefined' && document.hidden,
  onVisible: (listener) => {
    if (typeof document === 'undefined') return () => {};
    const handler = () => {
      if (!document.hidden) listener();
    };
    document.addEventListener('visibilitychange', handler);
    return () => document.removeEventListener('visibilitychange', handler);
  },
  onOnline: (listener) => {
    if (typeof window === 'undefined') return () => {};
    window.addEventListener('online', listener);
    return () => window.removeEventListener('online', listener);
  },
};

export class JMAPClient extends JmapCore implements IJMAPClient {
  constructor(serverUrl: string, username: string, password: string) {
    super(serverUrl, username, password, bulwarkHooks());
  }

  /** What the domain modules read from this client; see ClientHost. */
  private readonly host: ClientHost = this.hostFor();

  private hostFor(): ClientHost {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the getters read live state
    const client = this;
    return {
      transport: this.transport,
      get serverUrl() { return client.serverUrl; },
      get accountId() { return client.accountId; },
      get username() { return client.username; },
      get session() { return client.session; },
      get accounts() { return client.accounts; },
      get offlineOnly() { return client.offlineOnly; },
      get capabilities() { return client.capabilities; },
      api: this,
      refetchTruncatedBodyValues: (emails, accountId) => this.lists.refetchTruncatedBodyValues(emails, accountId),
      capableAccountIds: (capability, primaryId) => this.capableAccountIds(capability, primaryId),
      usingWithOwner: (capability) => this.usingWithOwner(capability),
      setDefaultIn: (method, accountId, id, using, failure) => this.setDefaultIn(method, accountId, id, using, failure),
      calendarUsing: () => this.calendars.calendarUsing(),
      fileUsing: () => this.files.fileUsing(),
      isLegacyFileNodeServer: (accountId) => this.files.isLegacyFileNodeServer(accountId),
      setShareWith: (method, accountId, id, principalId, rights, using, failure) => this.shares.setShareWith(method, accountId, id, principalId, rights, using, failure),
      hideFolders: (accountId, ids) => this.mailboxes.hiddenFolders.add(accountId, ids),
    };
  }

  getClientKind(): ClientKind {
    return 'server';
  }

  hasClientFeature(): boolean {
    return true;
  }

  /**
   * Stalwart takes a one-time code appended to the password
   * ("password$code"). When the session is refused, `callback` gives a fresh
   * code and the request goes out once more with it.
   */
  enableTotpReauth(basePassword: string, callback: () => Promise<string | null>): void {
    this.renewPasswordWith(async () => {
      if (!basePassword) return null;
      const code = await callback();
      return code ? `${basePassword}$${code}` : null;
    });
  }

  private readonly submission = new SubmissionSteps(this.host);

  private readonly lists = new MailListSteps(this.host);

  private readonly addressBooks = new AddressBookSteps(this.host);

  private readonly search = new MailSearchSteps(this.host);

  /** A client that answers from this device only, from a session kept with the offline data (#523). */
  static fromOfflineSession(serverUrl: string, username: string, session: unknown): JMAPClient {
    const client = new JMAPClient(serverUrl, username, '');
    client.offlineOnly = true;
    const snapshot = session as JmapSession;
    client.session = snapshot;
    client.capabilities = snapshot.capabilities || {};
    client.apiUrl = snapshot.apiUrl;
    client.downloadUrl = snapshot.downloadUrl;
    client.accounts = snapshot.accounts || {};
    client.accountId = snapshot.primaryAccounts?.["urn:ietf:params:jmap:mail"] || Object.keys(client.accounts)[0] || '';
    return client;
  }

  // Throws when the server does not answer: an empty result would read as
  // "these messages are gone", and callers would drop them from the list.
  getSomeEmails(emailsId: string[], accountId?: string): Promise<Email[]> {
    return this.lists.getSomeEmails(emailsId, accountId);
  }

  /**
   * Attachment parts of the given emails, keyed by email id, for list-row
   * chips. Kept out of the list request on purpose: the server has to read
   * each message's whole raw blob to answer it (#1089), so callers should
   * ask only for the rows that are on screen and have `hasAttachment`.
   * Ids the server does not return are absent from the map.
   */
  getEmailAttachments(emailIds: string[], accountId?: string): Promise<Map<string, Attachment[]>> {
    return this.lists.getEmailAttachments(emailIds, accountId);
  }

  /** The account that holds the submissions of mail in `accountId`. */
  submissionAccountFor(accountId?: string): string {
    return this.submission.submissionAccountFor(accountId);
  }

  /** Whether this server reads keyword sort the other way. Null until the client has probed it. */
  keywordSortInverted(accountId?: string): boolean | null {
    return this.lists.keywordSortInverted(accountId);
  }

  async getQuota(): Promise<StorageQuota | null> {
    if (!this.supportsQuota()) return null;
    try {
      const quotas = await quota.getQuotas(this.transport, this.accountId, { onError: 'empty', empty: null });
      return quotas ? toStorageQuota(quotas.list || []) : null;
    } catch {
      return null;
    }
  }

  private readonly mailboxes = new MailboxSteps(this.host);

  hiddenMailboxIds(accountId?: string): string[] {
    return this.mailboxes.hiddenMailboxIds(accountId);
  }

  getMailboxes(accountId?: string, options?: { includeHidden?: boolean }): Promise<Mailbox[]> {
    return this.mailboxes.getMailboxes(accountId, options);
  }

  getAllMailboxes(): Promise<Mailbox[]> {
    return this.mailboxes.getAllMailboxes();
  }

  /**
   * Like getAllMailboxes, but also returns the Mailbox collection `state`
   * (RFC 8620 §5.1) of every account fetched, keyed by accountId. The store
   * remembers those states so a later push can be resolved with
   * Mailbox/changes (delta) instead of re-fetching every folder tree.
   */
  getAllMailboxesWithState(): Promise<{ mailboxes: Mailbox[]; states: Record<string, string> }> {
    return this.mailboxes.getAllMailboxesWithState();
  }

  /**
   * Fetches only the given mailboxes (Mailbox/get with `ids`), mapped like
   * getAllMailboxes. Used to patch the folders a Mailbox/changes response
   * reported as updated without re-fetching the whole tree.
   */
  getMailboxesByIds(ids: string[], accountId?: string): Promise<Mailbox[]> {
    return this.mailboxes.getMailboxesByIds(ids, accountId);
  }

  /** Email/changes since `sinceState` for the account (see getCollectionChanges). */
  getEmailChanges(sinceState: string, accountId?: string, maxChanges?: number): Promise<CollectionChanges | null> {
    return this.mailboxes.getEmailChanges(sinceState, accountId, maxChanges);
  }

  /** Mailbox/changes since `sinceState` for the account (see getCollectionChanges). */
  getMailboxChanges(sinceState: string, accountId?: string, maxChanges?: number): Promise<CollectionChanges | null> {
    return this.mailboxes.getMailboxChanges(sinceState, accountId, maxChanges);
  }

  /**
   * Sort properties the server advertises for Email/query on this account
   * (RFC 8621 §1.3 `emailQuerySortOptions`), or null when it doesn't say.
   */
  getEmailQuerySortOptions(accountId?: string): string[] | null {
    return this.lists.getEmailQuerySortOptions(accountId);
  }

  // Throws when the page cannot be read. Answering with an empty page made a
  // failed refresh empty the list, and callers could not tell it from an
  // empty folder.
  getEmails(mailboxId?: string, accountId?: string, limit: number = 50, position: number = 0, hasKeyword?: string, pinnedFirst?: boolean, extraFilter?: Record<string, unknown>, order: SortLevel[] = []): Promise<{ emails: Email[], hasMore: boolean, total: number, state?: string, threadCounts?: Record<string, number>, draftThreads?: Record<string, string> }> {
    return this.lists.getEmails(mailboxId, accountId, limit, position, hasKeyword, pinnedFirst, extraFilter, order);
  }

  /** The account's drafts and their conversations (#1798), for a list shown without reading a page. */
  getDraftThreads(accountId?: string): Promise<Record<string, string> | undefined> {
    return this.lists.getDraftThreads(accountId);
  }

  getEmailsInMailbox(mailboxId: string): Promise<Email[]> {
    return this.lists.getEmailsInMailbox(mailboxId);
  }

  private readonly keywords = new KeywordSteps(this.host);

  getTagCounts(tagIds: string[], accountId?: string, excludeMailboxIds?: string[]): Promise<Record<string, { total: number; unread: number }>> {
    return this.keywords.getTagCounts(tagIds, accountId, excludeMailboxIds);
  }

  /**
   * Every keyword the account's messages actually carry, and how many messages
   * carry each.
   *
   * JMAP has no "list the keywords in use" call - a keyword exists only as a
   * property of the messages bearing it - so the only way to find them is to
   * walk the message list and union what turns up. Each page is one request:
   * an Email/query for the next slice of ids and an Email/get back-referencing
   * it, asking for nothing but `keywords`.
   *
   * Counting here rather than following up with `getTagCounts` costs nothing
   * extra - the messages are already in hand - and counts whatever spelling the
   * keyword actually has, which a `$label:`-shaped count query cannot do for a
   * keyword still written the legacy way. The trade is that a count is only
   * over the messages walked, so it is a floor rather than a total whenever
   * `complete` is false.
   *
   * The walk is capped at `limit` messages because an account can hold far more
   * mail than is worth paging through for this; `complete` says whether the cap
   * (or an abort) cut the scan short, so a caller can say so rather than
   * present a partial answer as the whole truth. Reading is all this does, and
   * it stops at the first failed page instead of retrying - a scan that ends
   * early is reported as incomplete, which is exactly what it is.
   */
  discoverKeywords(options?: {
    limit?: number;
    onProgress?: (scanned: number, total: number) => void;
    signal?: AbortSignal;
    /** Another account of this login, e.g. a group account (default: the own one). */
    accountId?: string;
  }): Promise<{ keywords: Record<string, number>; scanned: number; total: number; complete: boolean }> {
    return this.keywords.discoverKeywords(options);
  }

  /**
   * Extension-facing keyword enumeration.
   *
   * A JMAP server can advertise a narrow capability that enumerates all cached
   * keywords in one request, including provider labels with no messages.
   * Servers without the capability retain the existing message walk as a
   * transparent fallback.
   */
  getKeywords(options?: {
    limit?: number;
    onProgress?: (scanned: number, total: number) => void;
    signal?: AbortSignal;
  }): Promise<KeywordDiscoveryResult> {
    return this.keywords.getKeywords(options);
  }

  /**
   * Per-tab unread counts for message-list category tabs. One Email/query
   * (limit 0, calculateTotal) per tab, batched into as few requests as the
   * server's method-call ceiling allows. Each entry's `filter` is the tab's
   * resolved FilterCondition/FilterOperator (null = no extra condition, i.e.
   * all unread in the mailbox).
   */
  getCategoryUnreadCounts(mailboxId: string, tabs: Array<{ id: string; filter: Record<string, unknown> | null }>, accountId?: string): Promise<Record<string, number>> {
    return this.keywords.getCategoryUnreadCounts(mailboxId, tabs, accountId);
  }

  getEmail(emailId: string, accountId?: string): Promise<Email | null> {
    return this.lists.getEmail(emailId, accountId);
  }

  parseEmailBlob(blobId: string, accountId?: string): Promise<Email | null> {
    return this.lists.parseEmailBlob(blobId, accountId);
  }

  private readonly writes = new MessageWriteSteps(this.host);

  // The keyword writers below check the Email/set outcome: the server refuses
  // a keyword per message in `notUpdated`, not as a request error. Stalwart
  // 1.0 refuses keywords over 128 bytes (invalidProperties) and more than 100
  // keywords on one message (tooManyKeywords); a read-only shared folder
  // refuses any. Unchecked, the UI showed the change until the next reload.

  markAsRead(emailId: string, read: boolean = true, accountId?: string): Promise<void> {
    return this.writes.markAsRead(emailId, read, accountId);
  }

  batchMarkAsRead(emailIds: string[], read: boolean = true, accountId?: string): Promise<void> {
    return this.writes.batchMarkAsRead(emailIds, read, accountId);
  }

  toggleStar(emailId: string, starred: boolean, accountId?: string): Promise<void> {
    return this.writes.toggleStar(emailId, starred, accountId);
  }

  updateEmailKeywords(emailId: string, keywords: Record<string, boolean>, accountId?: string): Promise<void> {
    return this.writes.updateEmailKeywords(emailId, keywords, accountId);
  }

  setKeyword(emailId: string, keyword: string, accountId?: string): Promise<void> {
    return this.writes.setKeyword(emailId, keyword, accountId);
  }

  removeKeyword(emailId: string, keyword: string, accountId?: string): Promise<void> {
    return this.writes.removeKeyword(emailId, keyword, accountId);
  }

  /**
   * Apply the same keyword PatchObject fragment to many messages in one
   * Email/set. `patch` keys are `keywords/<name>` pointers with true (add)
   * or null (remove) values - the category-tab move primitive.
   */
  batchUpdateKeywords(emailIds: string[], patch: Record<string, boolean | null>, accountId?: string): Promise<void> {
    return this.writes.batchUpdateKeywords(emailIds, patch, accountId);
  }

  migrateKeyword(oldKeyword: string, newKeyword: string): Promise<KeywordMigration> {
    return this.keywords.migrateKeyword(oldKeyword, newKeyword);
  }

  deleteEmail(emailId: string, accountId?: string): Promise<void> {
    return this.writes.deleteEmail(emailId, accountId);
  }

  moveToTrash(emailId: string, trashMailboxId: string, accountId?: string, markAsRead?: boolean): Promise<void> {
    return this.writes.moveToTrash(emailId, trashMailboxId, accountId, markAsRead);
  }

  batchDeleteEmails(emailIds: string[], accountId?: string): Promise<void> {
    return this.writes.batchDeleteEmails(emailIds, accountId);
  }

  batchMoveEmails(emailIds: string[], toMailboxId: string, accountId?: string, markAsRead?: boolean): Promise<void> {
    return this.writes.batchMoveEmails(emailIds, toMailboxId, accountId, markAsRead);
  }

  batchArchiveEmails(emails: Array<{ id: string; receivedAt: string }>, archiveMailboxId: string, mode: 'single' | 'year' | 'month', existingMailboxes: Mailbox[], accountId?: string): Promise<void> {
    return this.writes.batchArchiveEmails(emails, archiveMailboxId, mode, existingMailboxes, accountId);
  }

  moveEmail(emailId: string, toMailboxId: string, accountId?: string): Promise<void> {
    return this.writes.moveEmail(emailId, toMailboxId, accountId);
  }

  addEmailToMailbox(emailId: string, mailboxId: string, accountId?: string): Promise<void> {
    return this.writes.addEmailToMailbox(emailId, mailboxId, accountId);
  }

  removeEmailsFromMailbox(emailIds: string[], mailboxId: string, accountId?: string): Promise<void> {
    return this.writes.removeEmailsFromMailbox(emailIds, mailboxId, accountId);
  }

  restoreEmails(emails: Array<{ id: string; mailboxIds: Record<string, boolean>; seen?: boolean }>, accountId?: string): Promise<void> {
    return this.writes.restoreEmails(emails, accountId);
  }

  emptyMailbox(mailboxId: string, accountId?: string): Promise<number> {
    return this.writes.emptyMailbox(mailboxId, accountId);
  }

  moveMailboxContents(fromMailboxId: string, toMailboxId: string, accountId?: string, markAsRead?: boolean): Promise<number> {
    return this.writes.moveMailboxContents(fromMailboxId, toMailboxId, accountId, markAsRead);
  }

  markMailboxAsRead(mailboxId: string, accountId?: string): Promise<number> {
    return this.writes.markMailboxAsRead(mailboxId, accountId);
  }

  markAllAsRead(excludeMailboxIds: string[] = [], accountId?: string): Promise<number> {
    return this.writes.markAllAsRead(excludeMailboxIds, accountId);
  }

  /** `keywords`: more keywords to set in the same patch ($phishing for a phishing report). */
  markAsSpam(emailId: string, accountId?: string, markAsRead?: boolean, keywords?: string[]): Promise<void> {
    return this.writes.markAsSpam(emailId, accountId, markAsRead, keywords);
  }

  /** `clearKeywords`: more keywords to remove in the same patch ($phishing when a report is undone). */
  undoSpam(emailId: string, originalMailboxId: string, accountId?: string, clearKeywords?: string[]): Promise<void> {
    return this.writes.undoSpam(emailId, originalMailboxId, accountId, clearKeywords);
  }

  createMailbox(name: string, parentId?: string, accountId?: string, options?: { role?: string }): Promise<Mailbox> {
    return this.mailboxes.createMailbox(name, parentId, accountId, options);
  }

  updateMailbox(mailboxId: string, changes: { name?: string; parentId?: string | null; role?: string | null; sortOrder?: number; isSubscribed?: boolean }, accountId?: string): Promise<void> {
    return this.mailboxes.updateMailbox(mailboxId, changes, accountId);
  }

  updateMailboxes(updates: Record<string, { name?: string; parentId?: string | null; role?: string | null; sortOrder?: number }>, accountId?: string): Promise<Record<string, string>> {
    return this.mailboxes.updateMailboxes(updates, accountId);
  }

  /**
   * Destroys a folder. By default the server refuses a non-empty folder
   * (`mailboxHasEmail`); with `removeEmails` the messages that are only in
   * this folder go with it (`onDestroyRemoveEmails`, RFC 8621 §2.5).
   */
  deleteMailbox(mailboxId: string, accountId?: string, options?: { removeEmails?: boolean }): Promise<void> {
    return this.mailboxes.deleteMailbox(mailboxId, accountId, options);
  }

  searchEmails(query: string, mailboxId?: string, accountId?: string, limit: number = 50, position: number = 0, options: SearchRequestOptions = {}): Promise<SearchEmailsResult> {
    return this.search.searchEmails(query, mailboxId, accountId, limit, position, options);
  }

  advancedSearchEmails(filter: Record<string, unknown>, accountId?: string, limit: number = 50, position: number = 0, options: SearchRequestOptions = {}): Promise<SearchEmailsResult> {
    return this.search.advancedSearchEmails(filter, accountId, limit, position, options);
  }

  getEmailFields(emailIds: string[], properties: string[], accountId?: string): Promise<Array<Record<string, unknown>>> {
    return this.lists.getEmailFields(emailIds, properties, accountId);
  }

  queryEmailFields(filter: Record<string, unknown>, properties: string[], accountId?: string, limit: number = 10000, opts?: { transfer?: boolean }): Promise<Array<Record<string, unknown>>> {
    return this.lists.queryEmailFields(filter, properties, accountId, limit, opts);
  }

  searchSentRecipients(query: string, sentMailboxId: string, accountId?: string, limit: number = 60): Promise<Array<{ name: string; email: string }>> {
    return this.lists.searchSentRecipients(query, sentMailboxId, accountId, limit);
  }

  getThread(threadId: string, accountId?: string): Promise<Thread | null> {
    return this.lists.getThread(threadId, accountId);
  }

  getThreads(threadIds: string[], accountId?: string): Promise<Thread[]> {
    return this.lists.getThreads(threadIds, accountId);
  }

  getThreadEmails(threadId: string, accountId?: string, options?: { newest?: number }): Promise<Email[]> {
    return this.lists.getThreadEmails(threadId, accountId, options);
  }

  private readonly identitySteps = new IdentitySteps(this.host);

  getIdentities(): Promise<Identity[]> {
    return this.identitySteps.getIdentities();
  }

  createIdentity(name: string, email: string, replyTo?: EmailAddress[] | null, bcc?: EmailAddress[] | null, textSignature?: string | null, htmlSignature?: string | null): Promise<Identity> {
    return this.identitySteps.createIdentity(name, email, replyTo, bcc, textSignature, htmlSignature);
  }

  updateIdentity(identityId: string, updates: {
      name?: string | null;
      replyTo?: EmailAddress[] | null;
      bcc?: EmailAddress[] | null;
      textSignature?: string | null;
      htmlSignature?: string | null;
    }): Promise<void> {
    return this.identitySteps.updateIdentity(identityId, updates);
  }

  deleteIdentity(identityId: string): Promise<void> {
    return this.identitySteps.deleteIdentity(identityId);
  }

  getVacationResponse(accountId?: string): Promise<VacationResponse> {
    return this.identitySteps.getVacationResponse(accountId);
  }

  setVacationResponse(updates: Partial<VacationResponse>, accountId?: string): Promise<void> {
    return this.identitySteps.setVacationResponse(updates, accountId);
  }

  createDraft(to: string[], subject: string, body: string, cc?: string[], bcc?: string[], identityId?: string, fromEmail?: string, draftId?: string, attachments?: Array<{ blobId: string; name: string; type: string; size: number; disposition?: 'attachment' | 'inline'; cid?: string }>, fromName?: string, htmlBody?: string, inReplyTo?: string[], references?: string[], options?: { priority?: MessagePriority; accountId?: string; previousDraftAccountId?: string; classification?: string | null; keywords?: string[] }): Promise<string> {
    return this.submission.createDraft(to, subject, body, cc, bcc, identityId, fromEmail, draftId, attachments, fromName, htmlBody, inReplyTo, references, options);
  }

  sendEmail(to: string[], subject: string, body: string, cc?: string[], bcc?: string[], identityId?: string, fromEmail?: string, draftId?: string, fromName?: string, htmlBody?: string, attachments?: Array<{ blobId: string; name: string; type: string; size: number; disposition?: 'attachment' | 'inline'; cid?: string }>, inReplyTo?: string[], references?: string[], delayedUntil?: string, envelopeMailFrom?: string, options?: SubmissionSendOptions & { draftAccountId?: string; messageId?: string; existingCopyId?: string; partsRepointed?: boolean }): Promise<SendEmailResult> {
    return this.submission.sendEmail(to, subject, body, cc, bcc, identityId, fromEmail, draftId, fromName, htmlBody, attachments, inReplyTo, references, delayedUntil, envelopeMailFrom, options);
  }

  private readonly imipSteps = new ImipSteps(this.host);

  /**
   * Send an iMIP (RFC 6047) REPLY email to the organizer after an RSVP.
   *
   * Fallback only: when `sendSchedulingMessages` is passed to the
   * CalendarEvent/set RSVP patch, the server sends the iTIP REPLY itself -
   * calling this in addition produces duplicate reply emails.
   */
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
  }): Promise<void> {
    return this.imipSteps.sendImipReply(opts);
  }

  /**
   * Send an iMIP (RFC 6047) REQUEST email to all participants of a calendar event.
   *
   * Fallback only: when `sendSchedulingMessages` is passed to CalendarEvent/set,
   * the server (Stalwart) queues the iTIP messages itself - calling this in
   * addition produces duplicate invitation emails. Note the generated ICS is
   * a minimal snapshot (no RRULE/VTIMEZONE), so server-side scheduling should
   * always be preferred.
   */
  sendImipInvitation(event: CalendarEvent): Promise<void> {
    return this.imipSteps.sendImipInvitation(event);
  }

  /**
   * Send an iMIP (RFC 6047) CANCEL email to all participants of a calendar event.
   *
   * Fallback only: when `sendSchedulingMessages` is passed to the
   * CalendarEvent/set destroy, the server sends the iTIP CANCEL itself -
   * calling this in addition produces duplicate cancellation emails.
   */
  sendImipCancellation(event: CalendarEvent): Promise<void> {
    return this.imipSteps.sendImipCancellation(event);
  }

  /**
   * Import a raw RFC822 message (referenced by a previously-uploaded blob) into
   * one or more mailboxes. Returns the new email id. Used for sending MDNs,
   * where the exact MIME bytes must be preserved (Email/set can't express a
   * multipart/report report-type parameter reliably).
   */
  importEmail(blobId: string, mailboxIds: Record<string, boolean>, keywords?: Record<string, boolean>, accountId?: string): Promise<string | null> {
    return this.writes.importEmail(blobId, mailboxIds, keywords, accountId);
  }

  /**
   * Send an RFC 8098 Message Disposition Notification (read receipt) in reply
   * to a message that carried a Disposition-Notification-To header. Builds the
   * multipart/report, uploads it as a blob, imports it into Sent, then submits
   * it with an explicit envelope (MAIL FROM = our identity, RCPT TO = the
   * requesting address).
   */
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
  }): Promise<void> {
    return this.submission.sendReadReceipt(params);
  }

  /**
   * Object URL for a blob. It shares the webmail origin and the type comes
   * from whoever sent the blob, so it is re-typed to something no browser
   * runs as a document (toInertBlob); image/svg+xml and text/html come back
   * as application/octet-stream.
   */
  async fetchBlobAsObjectUrl(blobId: string, name?: string, type?: string, accountId?: string): Promise<string> {
    const blob = await this.fetchBlob(blobId, name, type, accountId);
    return URL.createObjectURL(toInertBlob(blob));
  }

  /**
   * Whether a sender or subject sorted list of the account keeps the order
   * the server returned. Stalwart 1.0 collates those itself (lowercased
   * byte-order keys, empty values last), which the client comparator would
   * only disturb. 0.16 compares the raw bytes, capitals before lowercase, so
   * its pages are re-sorted case-insensitively. Every 1.0 account lists
   * principals:owner in its accountCapabilities; 0.16 never does.
   */
  keepsServerTextOrder(accountId?: string): boolean {
    return this.lists.keepsServerTextOrder(accountId);
  }

  getAccountInfo(accountId: string): AccountInfo | null {
    const account = this.accounts[accountId];
    if (!account) return null;
    return {
      name: account.name ?? '',
      isPersonal: account.isPersonal === true,
      isReadOnly: account.isReadOnly === true,
      accountCapabilities: account.accountCapabilities ?? {},
    };
  }

  private readonly calendars = new CalendarSteps(this.host);

  /**
   * The most participants an event may have, from the account's calendars
   * capability (`maxParticipantsPerEvent`; the primary calendar account's
   * when the account names none), or null when it is not advertised.
   * Stalwart 1.0 refuses to create or update an event with more ATTENDEEs,
   * an answer to an invitation included; 0.16 advertises the same value
   * without enforcing it.
   */
  getMaxParticipantsPerEvent(accountId?: string): number | null {
    return this.calendars.getMaxParticipantsPerEvent(accountId);
  }

  getMaxDelayedSend(accountId?: string): number {
    return this.submission.getMaxDelayedSend(accountId);
  }

  hasDelayedSend(accountId?: string): boolean {
    return this.submission.hasDelayedSend(accountId);
  }

  /**
   * The account a message sent From `fromEmail` belongs to: where it is
   * created, submitted and filed in Sent (#1090).
   *
   * Matching the session account *name* against the address alone misses a
   * group mailbox whose account name is not that address (a bare principal
   * name such as "team", a display name), an alias identity of the group, and
   * a sub-addressed From (team+tag@). Stalwart also lists a group's send-as
   * identity among the member's own identities, so the send then silently went
   * through the member's account and its Sent copy landed there.
   *
   * Order: an account named exactly `fromEmail`; then an account that owns an
   * identity for the address - exact, then sub-address, then wildcard, and a
   * delegated (group/shared) account before the primary one, since the
   * primary may merely mirror the group's identity; else the primary account.
   * A sub-address of the member's own address stays theirs even when a
   * shared catch-all account has a wildcard identity for the domain.
   */
  resolveSendAccountId(fromEmail?: string): Promise<string> {
    return this.submission.resolveSendAccountId(fromEmail);
  }

  /**
   * Whether the submission account advertises an SMTP extension (RFC 8621
   * §1.3 `submissionExtensions`), e.g. "DSN" or "REQUIRETLS".
   */
  supportsSubmissionExtension(extension: string, accountId?: string): boolean {
    return this.submission.supportsSubmissionExtension(extension, accountId);
  }

  /**
   * Accounts (primary + shared/group) visible in this session, each tagged with
   * the capabilities the user may use with it (accountSupports()). Primary
   * account first; a non-primary account is listed when it supports at least
   * one editable capability. Name from the session account (primary falls back
   * to the username). Drives the settings "Shared with me" list and the
   * scoped-settings tab gating.
   */
  getSharedAccounts(): SharedAccount[] {
    const primaryId = this.getSieveAccountId();
    const toEntry = (id: string, isPrimary: boolean): SharedAccount => {
      const account = this.accounts[id];
      const has = (cap: string) => this.accountSupports(id, cap);
      return {
        id,
        name: account?.name || (isPrimary ? (this.username || id) : id),
        isPrimary,
        capabilities: {
          mail: has("urn:ietf:params:jmap:mail"),
          sieve: has("urn:ietf:params:jmap:sieve"),
          calendars: has("urn:ietf:params:jmap:calendars"),
          contacts: has("urn:ietf:params:jmap:contacts"),
          filenode: has("urn:ietf:params:jmap:filenode"),
        },
      };
    };

    const result = [toEntry(primaryId, true)];
    for (const id of Object.keys(this.accounts)) {
      if (id === primaryId) continue;
      const entry = toEntry(id, false);
      if (Object.values(entry.capabilities).some(Boolean)) {
        result.push(entry);
      }
    }
    return result;
  }

  /**
   * Sieve-capable accounts (primary + shared/group), for the filters UI.
   * Thin wrapper over getSharedAccounts() filtered to the sieve capability.
   */
  getSieveAccounts(): { id: string; name: string; isPrimary: boolean }[] {
    return this.getSharedAccounts()
      .filter((a) => a.isPrimary || a.capabilities.sieve)
      .map(({ id, name, isPrimary }) => ({ id, name, isPrimary }));
  }

  getSieveCapabilities(accountId?: string): SieveCapabilities | null {
    return sieve.getSieveCapabilities(this.transport, accountId);
  }

  getSieveScripts(accountId?: string): Promise<SieveScript[]> {
    return sieve.getSieveScripts(this.transport, accountId);
  }

  getSieveScriptContent(blobId: string, accountId?: string): Promise<string> {
    return sieve.getSieveScriptContent(this.transport, blobId, accountId);
  }

  createSieveScript(name: string, content: string, activate?: boolean, accountId?: string): Promise<SieveScript> {
    return sieve.createSieveScript(this.transport, name, content, activate, accountId);
  }

  updateSieveScript(scriptId: string, content: string, activate?: boolean, accountId?: string): Promise<void> {
    return sieve.updateSieveScript(this.transport, scriptId, content, activate, accountId);
  }

  deleteSieveScript(scriptId: string, accountId?: string): Promise<void> {
    return sieve.deleteSieveScript(this.transport, scriptId, accountId);
  }

  activateSieveScript(scriptId: string, accountId?: string): Promise<void> {
    return sieve.activateSieveScript(this.transport, scriptId, accountId);
  }

  deactivateSieveScript(accountId?: string): Promise<void> {
    return sieve.deactivateSieveScript(this.transport, accountId);
  }

  /** A SieveScript/set made only of the activation request argument `change`. */
  validateSieveScript(content: string, accountId?: string): Promise<{ isValid: boolean; errors?: string[] }> {
    return sieve.validateSieveScript(this.transport, content, accountId);
  }

  /**
   * Whether ContactCard/set in the account takes a `media` entry that carries
   * a blobId. Stalwart 1.0 embeds contact media as blobs and lists ContactCard
   * among the blob capability's supportedTypeNames (RFC 9404); 0.16 lists only
   * Email, Thread and SieveScript, and refuses such an entry with
   * invalidProperties ("blobIds in media is not supported."). A refusal seen
   * at runtime (rejectContactBlobMedia) wins for the rest of the session.
   */
  supportsContactBlobMedia(accountId?: string): boolean {
    return this.addressBooks.supportsContactBlobMedia(accountId);
  }

  /**
   * Whether CalendarEvent/set in the account keeps a link that carries a
   * blobId, which is how a file is attached to an event. Stalwart 1.0 does
   * and lists CalendarEvent among the blob capability's supportedTypeNames;
   * 0.16 lists only Email, Thread and SieveScript, and silently drops such a
   * link from the event while it keeps links with an href.
   */
  supportsCalendarBlobLinks(accountId?: string): boolean {
    return this.calendars.supportsCalendarBlobLinks(accountId);
  }

  rejectContactBlobMedia(accountId?: string): void {
    return this.addressBooks.rejectContactBlobMedia(accountId);
  }

  getAddressBooks(options?: { throwOnError?: boolean }): Promise<AddressBook[]> {
    return this.addressBooks.getAddressBooks(options);
  }

  /**
   * Throws PartialAccountsError when an account couldn't answer, with what the
   * others gave, so a failure doesn't read as that account having no books.
   */
  getAllAddressBooks(): Promise<AddressBook[]> {
    return this.addressBooks.getAllAddressBooks();
  }

  createAddressBook(name: string): Promise<AddressBook> {
    return this.addressBooks.createAddressBook(name);
  }

  updateAddressBook(addressBookId: string, updates: Partial<AddressBook>, targetAccountId?: string): Promise<void> {
    return this.addressBooks.updateAddressBook(addressBookId, updates, targetAccountId);
  }

  /**
   * Mark an address book as the account default. `isDefault` is read-only in
   * AddressBook/set - the default is changed via the `onSuccessSetIsDefault`
   * request argument instead (same shape as Calendar/set).
   */
  setDefaultAddressBook(addressBookId: string, targetAccountId?: string): Promise<void> {
    return this.addressBooks.setDefaultAddressBook(addressBookId, targetAccountId);
  }

  /**
   * Makes `id` the account's default with the `onSuccessSetIsDefault` request
   * argument: `isDefault` itself is read-only in /set.
   */
  private async setDefaultIn(method: SetMethod, accountId: string, id: string, using: string[], failure: string): Promise<void> {
    await invoke(this.transport,
      call(method, { accountId, onSuccessSetIsDefault: id }),
      { onError: 'throw', message: failure, serverReason: true }, using,
    );
  }

  deleteAddressBook(addressBookId: string, targetAccountId?: string, options?: { removeContents?: boolean }): Promise<void> {
    return this.addressBooks.deleteAddressBook(addressBookId, targetAccountId, options);
  }

  private readonly principalSteps = new PrincipalSteps(this.host);

  // ── Sharing (RFC 9670) ──────────────────────────────────────────────────────

  /**
   * List all principals visible to the user (RFC 9670), and how complete the
   * list is; callers filter client-side. Paged by maxObjectsInGet: an
   * unbounded query hands every id to the chained Principal/get, which the
   * server refuses with `requestTooLarge` once the directory holds more than
   * that (500).
   *
   * Stalwart 1.0 refuses Principal/query with `forbidden` unless the
   * administrator allows directory queries, which is off by default; 0.16
   * does the same for a role without the query permission. The chained get
   * then fails with `invalidResultReference`, so only the query's own error
   * says why. The listing is then `restricted` to what Principal/get without
   * ids still returns: on 1.0 the principals the user knows, on 0.16
   * everyone, unless the role may not read principals either.
   */
  listPrincipals(targetAccountId?: string, options?: { throwOnError?: boolean }): Promise<PrincipalListing> {
    return this.principalSteps.listPrincipals(targetAccountId, options);
  }

  /** The principals of {@link listPrincipals}, without the status. */
  getPrincipals(targetAccountId?: string, options?: { throwOnError?: boolean }): Promise<Principal[]> {
    return this.principalSteps.getPrincipals(targetAccountId, options);
  }

  // ── CalendarEventNotification (draft-ietf-jmap-calendars §7) ───

  /**
   * Pending event notifications (invitations, updates, cancellations made by
   * other participants), oldest first. `event` is requested for the title
   * only; the default property set omits it.
   */
  getCalendarEventNotifications(): Promise<CalendarEventNotification[]> {
    return this.calendars.getCalendarEventNotifications();
  }

  /** Acknowledges (destroys) event notifications that have been shown. */
  destroyCalendarEventNotifications(ids: string[]): Promise<void> {
    return this.calendars.destroyCalendarEventNotifications(ids);
  }

  // ── ParticipantIdentity (draft-ietf-jmap-calendars §6) ─────────

  /**
   * The calendar addresses this user can organise events as, with the
   * server's default flagged. Empty when the server has no calendars.
   */
  getParticipantIdentities(): Promise<CalendarParticipantIdentity[]> {
    return this.calendars.getParticipantIdentities();
  }

  /** Makes `id` the default identity (ParticipantIdentity/set onSuccessSetIsDefault). */
  setDefaultParticipantIdentity(id: string): Promise<void> {
    return this.calendars.setDefaultParticipantIdentity(id);
  }

  // ── Principal/getAvailability (free/busy) ──────────────────────

  /** Whether the server can answer free/busy queries for its principals. */
  supportsAvailability(): boolean {
    return this.principalSteps.supportsAvailability();
  }

  /**
   * Whether this user may ask for other people's free/busy. The session
   * advertises free/busy either way, so the answer comes from the user's own
   * principal: Stalwart 1.0 sets `capabilities[calendars].mayGetAvailability`
   * to false while the administrator has directory queries off, and answers
   * every getAvailability with `forbidden` then. 0.16 leaves that object
   * empty, which means go ahead. A `forbidden` answer here (a role without
   * the principal permissions) means no as well; other failures throw.
   */
  mayGetAvailability(): Promise<boolean> {
    return this.principalSteps.mayGetAvailability();
  }

  /**
   * The principal type ("individual", "group") of each id. Stalwart uses the
   * account id as the principal id, and Principal/get answers for accounts
   * the user can access even with directory queries off. Null when the
   * server has no principals or refuses.
   */
  getPrincipalTypes(ids: string[]): Promise<Record<string, string> | null> {
    return this.principalSteps.getPrincipalTypes(ids);
  }

  /**
   * The principals behind accounts, by account id: who owns a calendar shared
   * with the user, with their name and address. Principal/get answers for
   * accounts the user can access even with directory queries off. A failed
   * request gives an empty answer.
   */
  getAccountOwners(ids: string[]): Promise<Record<string, Principal>> {
    return this.principalSteps.getAccountOwners(ids);
  }

  private readonly metadata = new MetadataSteps(this.host);

  /** Whether Bulwark may keep data in this account's Inbox metadata (lib/jmap/bulwark-metadata.ts). */
  supportsBulwarkMetadata(accountId?: string): boolean {
    return this.metadata.supportsBulwarkMetadata(accountId);
  }

  /**
   * Bulwark's metadata entries of the account's Inbox, by key, shared or the
   * user's private ones. Null when the server has no usable metadata.
   */
  getBulwarkMetadata(accountId?: string, options?: { private?: boolean }): Promise<Record<string, unknown> | null> {
    return this.metadata.getBulwarkMetadata(accountId, options);
  }

  /**
   * Writes one Bulwark metadata entry of the account's Inbox (null removes
   * it), leaving every other entry as it is. Throws MetadataTooLargeError
   * when the server refuses the size, MetadataUnsupportedError when the
   * account has no metadata.
   */
  setBulwarkMetadata(accountId: string | undefined, key: string, value: unknown, options?: { private?: boolean }): Promise<void> {
    return this.metadata.setBulwarkMetadata(accountId, key, value, options);
  }

  /**
   * Whether the account advertises vendor metadata on mailboxes, whatever
   * its last request did (supportsBulwarkMetadata also pauses after a
   * failure). False means the server keeps no metadata for this account.
   */
  advertisesBulwarkMetadata(accountId?: string): boolean {
    return this.metadata.advertisesBulwarkMetadata(accountId);
  }

  /**
   * Changes values inside one Bulwark metadata entry of the account's Inbox
   * and nothing else: each patch path (segments, escaped here) is set, null
   * removes it, an empty path is the whole entry. Returns the Mailbox state
   * after the change, so a caller can recognise the push of its own write.
   * Throws MetadataTooLargeError (the server's size limit),
   * MetadataPatchError (a parent of a path doesn't exist) and
   * MetadataUnsupportedError.
   */
  patchBulwarkMetadata(accountId: string | undefined, key: string, patches: Array<{ path: string[]; value: unknown }>): Promise<{ newState?: string }> {
    return this.metadata.patchBulwarkMetadata(accountId, key, patches);
  }

  /** Whether the account advertises the user's own (private) metadata on mailboxes. */
  advertisesPrivateBulwarkMetadata(accountId?: string): boolean {
    return this.metadata.advertisesPrivateBulwarkMetadata(accountId);
  }

  /**
   * Applies several changes to the account's Inbox metadata in one update,
   * all or none: whole entries, or single members of entries that exist.
   * Other entries and members stay as they are. Returns the Mailbox state
   * after the change. Throws like patchBulwarkMetadata.
   */
  updateBulwarkMetadata(accountId: string | undefined, changes: BulwarkMetadataChange[], options?: { private?: boolean }): Promise<{ newState?: string }> {
    return this.metadata.updateBulwarkMetadata(accountId, changes, options);
  }

  /**
   * The busy periods of a principal between `utcStart` and `utcEnd`
   * (Principal/getAvailability). Event details are never requested: this
   * only tells whether an attendee is free, not what they are doing.
   * A refusal throws with the JMAP error type: `forbidden` when the server
   * won't answer free/busy for this user, `rateLimit` on Stalwart 1.0 after
   * 100 calls a minute.
   */
  getPrincipalAvailability(principalId: string, utcStart: Date, utcEnd: Date): Promise<BusyPeriod[]> {
    return this.principalSteps.getPrincipalAvailability(principalId, utcStart, utcEnd);
  }

  /**
   * The busy periods of several principals over one window, batched into as
   * few requests as maxCallsInRequest allows: Principal/getAvailability takes
   * a single id. Each principal gets its periods, or the error type its call
   * was refused with. Batching saves round trips only: Stalwart 1.0 counts
   * every call against its limit of 100 a minute. A failed request throws.
   */
  getPrincipalsAvailability(principalIds: string[], utcStart: Date, utcEnd: Date): Promise<Record<string, PrincipalAvailability>> {
    return this.principalSteps.getPrincipalsAvailability(principalIds, utcStart, utcEnd);
  }

  private readonly shares = new ShareSteps(this.host);

  // ── ShareNotification (RFC 9670 §3) ────────────────────────────

  /** Whether the server can report who shared what with this user. */
  supportsShareNotifications(): boolean {
    return this.shares.supportsShareNotifications();
  }

  /**
   * Every pending share notification of the user's own account, oldest
   * first. The list is small by construction: notifications are destroyed
   * once they have been shown (see destroyShareNotifications).
   */
  getShareNotifications(): Promise<ShareNotification[]> {
    return this.shares.getShareNotifications();
  }

  /** Acknowledges (destroys) share notifications that have been shown. */
  destroyShareNotifications(ids: string[]): Promise<void> {
    return this.shares.destroyShareNotifications(ids);
  }

  /**
   * Add, update, or remove a principal's rights on a calendar.
   * Pass `rights: null` to revoke access.
   */
  setCalendarShare(calendarId: string, principalId: string, rights: CalendarRights | null, targetAccountId?: string): Promise<void> {
    return this.shares.setCalendarShare(calendarId, principalId, rights, targetAccountId);
  }

  /**
   * Add, update, or remove a principal's rights on an address book.
   * Pass `rights: null` to revoke access.
   */
  setAddressBookShare(addressBookId: string, principalId: string, rights: AddressBookRights | null, targetAccountId?: string): Promise<void> {
    return this.shares.setAddressBookShare(addressBookId, principalId, rights, targetAccountId);
  }

  // ── Mailbox sharing (urn:ietf:params:jmap:mail:share) ─────────────

  /** Whether the account's server accepts `shareWith` on Mailbox objects. */
  supportsMailboxSharing(accountId?: string): boolean {
    return this.shares.supportsMailboxSharing(accountId);
  }

  /**
   * The current `shareWith` map of one folder. Fetched on demand (the share
   * dialog) rather than with every folder list: Stalwart omits shareWith from
   * Mailbox/get unless it is requested, and it is only needed here.
   */
  getMailboxShareWith(mailboxId: string, accountId?: string): Promise<Record<string, MailboxRights> | null> {
    return this.shares.getMailboxShareWith(mailboxId, accountId);
  }

  /**
   * Grants (`rights`) or revokes (`null`) a principal's access to a folder
   * via a `shareWith/{principalId}` patch, like the calendar / address book
   * variants.
   */
  setMailboxShare(mailboxId: string, principalId: string, rights: MailboxRights | null, accountId?: string): Promise<void> {
    return this.shares.setMailboxShare(mailboxId, principalId, rights, accountId);
  }

  private readonly teamNotes = new TeamNoteSteps(this.host);

  // ── Team notes (lib/team-mailboxes) ──────────────────────────────
  // Always the server's word (networkOnly): notes are never kept on the
  // device, so an offline answer would wrongly say "no notes".

  /** Email/query of team notes, newest first, and Email/get of the page, in one request. */
  queryTeamNotes(accountId: string, filter: Record<string, unknown>, options: { limit: number; position?: number; properties: readonly string[] }): Promise<{ ids: string[]; list: Array<Record<string, unknown>>; total?: number; state?: string }> {
    return this.teamNotes.queryTeamNotes(accountId, filter, options);
  }

  /** Email/get of team notes by id; with `text`, their plain text too. */
  getTeamNotes(accountId: string, ids: readonly string[], properties: readonly string[], options: { text?: boolean } = {}): Promise<{ list: Array<Record<string, unknown>>; state?: string; notFound: string[] }> {
    return this.teamNotes.getTeamNotes(accountId, ids, properties, options);
  }

  /**
   * Creates one note (lib/team-mailboxes/note-format.ts buildNoteEmail).
   * Throws a JmapError whose type says why (forbidden, overQuota, ...).
   */
  createTeamNote(accountId: string, email: Record<string, unknown>): Promise<{ id: string; threadId?: string }> {
    return this.teamNotes.createTeamNote(accountId, email);
  }

  /** Destroys one note for good (never to Trash). */
  destroyTeamNote(accountId: string, id: string): Promise<void> {
    return this.teamNotes.destroyTeamNote(accountId, id);
  }

  /**
   * Creates the "Team notes" folder at the root of a group account,
   * unsubscribed (IMAP clients that show only subscribed folders hide it),
   * then gives it the Inbox's sharing so whoever reads the team mailbox reads
   * its notes. Returns the new folder's raw id. A sharing failure doesn't
   * undo the folder.
   */
  createTeamNotesFolder(accountId: string, name: string, shareWith: Record<string, MailboxRights> | null): Promise<string> {
    return this.teamNotes.createTeamNotesFolder(accountId, name, shareWith);
  }

  /** Replaces a folder's whole `shareWith`. */
  setMailboxShareWith(mailboxId: string, shareWith: Record<string, MailboxRights>, accountId?: string): Promise<void> {
    return this.shares.setMailboxShareWith(mailboxId, shareWith, accountId);
  }

  // ── Sharing many items at once (the Delegates page) ──────────────

  /**
   * Whether the server keeps a folder's "mark as read" and keyword rights as
   * one right, so a read-only share can also flag mail. Stalwart 1.0 does
   * (a read grant reads back with maySetKeywords); every 1.0 account lists
   * principals:owner, which 0.16 never does (see keepsServerTextOrder).
   */
  sharesSeenWithKeywords(accountId?: string): boolean {
    return this.shares.sharesSeenWithKeywords(accountId);
  }

  /**
   * Every folder, calendar and address book of the user's own account with
   * its `shareWith`, and the files that are shared with someone. A type the
   * account can't share is left out; one whose read failed is in `failed`,
   * so the caller doesn't mistake it for "shared with nobody".
   */
  getShareTargets(include: { calendars?: boolean; contacts?: boolean; files?: boolean } = {}): Promise<{ targets: ShareTarget[]; failed: ShareKind[] }> {
    return this.shares.getShareTargets(include);
  }

  /**
   * Applies `shareWith` changes to many items in as few requests as the
   * server's limits allow, and says for each one whether it worked. Never
   * throws: a request that fails marks its items failed.
   */
  applyShareChanges(changes: ShareChange[]): Promise<ShareChangeResult[]> {
    return this.shares.applyShareChanges(changes);
  }

  /**
   * The principal with this address, through a directory query. `forbidden`
   * when the server refuses queries (Stalwart 1.0 with directory queries off,
   * the default), with `directoryQueriesOff` when that is the reason.
   */
  findPrincipalByEmail(email: string): Promise<{ principal: Principal | null; status: "ok" | "forbidden" | "error"; directoryQueriesOff?: boolean }> {
    return this.principalSteps.findPrincipalByEmail(email);
  }

  getContacts(addressBookId?: string, options?: { throwOnError?: boolean }): Promise<ContactCard[]> {
    return this.addressBooks.getContacts(addressBookId, options);
  }

  /**
   * Throws PartialAccountsError when an account couldn't answer, with what the
   * others gave, so a failure doesn't read as that account having no cards.
   */
  getAllContacts(): Promise<ContactCard[]> {
    return this.addressBooks.getAllContacts();
  }

  getContact(contactId: string, accountId?: string): Promise<ContactCard | null> {
    return this.addressBooks.getContact(contactId, accountId);
  }

  createContact(contact: Partial<ContactCard>, targetAccountId?: string): Promise<ContactCard> {
    return this.addressBooks.createContact(contact, targetAccountId);
  }

  updateContact(contactId: string, updates: Partial<ContactCard>, targetAccountId?: string): Promise<void> {
    return this.addressBooks.updateContact(contactId, updates, targetAccountId);
  }

  deleteContact(contactId: string, targetAccountId?: string): Promise<void> {
    return this.addressBooks.deleteContact(contactId, targetAccountId);
  }

  searchContacts(query: string): Promise<ContactCard[]> {
    return this.addressBooks.searchContacts(query);
  }

  getCalendars(): Promise<Calendar[]> {
    return this.calendars.getCalendars();
  }

  getAllCalendars(): Promise<Calendar[]> {
    return this.calendars.getAllCalendars();
  }

  /**
   * getAllCalendars() for callers that reconcile state against the list: a
   * failure on the primary account throws instead of yielding a list without
   * its calendars, and shared accounts that could not be loaded are named in
   * `failedAccountIds`. Read as "no calendars", a failed fetch dropped every
   * calendar from the persisted selection.
   */
  getAllCalendarsWithFailures(): Promise<{ calendars: Calendar[]; failedAccountIds: string[] }> {
    return this.calendars.getAllCalendarsWithFailures();
  }

  createCalendar(calendar: Partial<Calendar>, targetAccountId?: string, options?: CreateCalendarOptions): Promise<Calendar> {
    return this.calendars.createCalendar(calendar, targetAccountId, options);
  }

  updateCalendar(calendarId: string, updates: Partial<Calendar>, targetAccountId?: string): Promise<void> {
    return this.calendars.updateCalendar(calendarId, updates, targetAccountId);
  }

  /**
   * Mark a calendar as the account default. `isDefault` is read-only in
   * Stalwart's Calendar/set - the default is changed via the
   * `onSuccessSetIsDefault` request argument instead.
   */
  setDefaultCalendar(calendarId: string, targetAccountId?: string): Promise<void> {
    return this.calendars.setDefaultCalendar(calendarId, targetAccountId);
  }

  deleteCalendar(calendarId: string, targetAccountId?: string): Promise<void> {
    return this.calendars.deleteCalendar(calendarId, targetAccountId);
  }

  /**
   * Every event of the account (or of `calendarIds`), with only the
   * identity properties (CALENDAR_EVENT_IDENTITY_PROPERTIES) filled in.
   */
  getCalendarEvents(calendarIds?: string[], targetAccountId?: string): Promise<CalendarEvent[]> {
    return this.calendars.getCalendarEvents(calendarIds, targetAccountId);
  }

  /**
   * Whether CalendarEvent/set accepts the synthetic ids that
   * CalendarEvent/query?expandRecurrences=true hands out (Stalwart >= 0.16.20).
   *
   * Probed once per client with a side-effect-free update of a synthetic id
   * whose event cannot exist (see SYNTHETIC_ID_PROBE): a server that still
   * rejects synthetic ids answers `invalidProperties` before looking the
   * event up, one that supports them answers `notFound`. Anything else
   * (transport error, non-Stalwart server) counts as unsupported so the
   * client-side expansion keeps being used. The session's first Calendar/get
   * carries the probe along (getCalendars), so the usual calendar start-up
   * pays no extra round trip; a range query that comes first probes itself.
   */
  supportsSyntheticCalendarIds(): Promise<boolean> {
    return this.calendars.supportsSyntheticCalendarIds();
  }

  queryAllCalendarEvents(filter: CalendarEventFilter, sort?: Array<{ property: string; isAscending: boolean }>, limit?: number, options?: CalendarQueryOptions): Promise<CalendarEvent[]> {
    return this.calendars.queryAllCalendarEvents(filter, sort, limit, options);
  }

  queryCalendarEvents(filter: CalendarEventFilter, sort?: Array<{ property: string; isAscending: boolean }>, limit?: number, targetAccountId?: string, options?: CalendarQueryOptions): Promise<CalendarEvent[]> {
    return this.calendars.queryCalendarEvents(filter, sort, limit, targetAccountId, options);
  }

  /** One event with its recurrence overrides, or null when the server has no such id. */
  getCalendarEvent(id: string, targetAccountId?: string): Promise<CalendarEvent | null> {
    return this.calendars.getCalendarEvent(id, targetAccountId);
  }

  createCalendarEvent(event: Partial<CalendarEvent>, sendSchedulingMessages?: boolean, targetAccountId?: string): Promise<CalendarEvent> {
    return this.calendars.createCalendarEvent(event, sendSchedulingMessages, targetAccountId);
  }

  /**
   * Batch-create multiple calendar events in a single JMAP request.
   * Returns arrays of successfully created events and failed creation keys.
   */
  batchCreateCalendarEvents(events: Partial<CalendarEvent>[], targetAccountId?: string, sendSchedulingMessages = false): Promise<{ created: CalendarEvent[]; failed: string[]; notCreated: Record<string, CalendarSetError> }> {
    return this.calendars.batchCreateCalendarEvents(events, targetAccountId, sendSchedulingMessages);
  }

  updateCalendarEvent(eventId: string, updates: Partial<CalendarEvent>, sendSchedulingMessages?: boolean, targetAccountId?: string, options?: CalendarEventUpdateOptions): Promise<void> {
    return this.calendars.updateCalendarEvent(eventId, updates, sendSchedulingMessages, targetAccountId, options);
  }

  parseCalendarEvents(accountId: string, blobId: string): Promise<Partial<CalendarEvent>[]> {
    return this.calendars.parseCalendarEvents(accountId, blobId);
  }

  deleteCalendarEvent(eventId: string, sendSchedulingMessages?: boolean, targetAccountId?: string): Promise<void> {
    return this.calendars.deleteCalendarEvent(eventId, sendSchedulingMessages, targetAccountId);
  }

  /**
   * Destroy events in batches. Per-id failures come back in `notDestroyed`
   * (with the server's type/description) so the caller can report them;
   * a method-level error, or a batch in which nothing at all could be
   * destroyed, rejects with the first description. (#434)
   */
  batchDeleteCalendarEvents(eventIds: string[], targetAccountId?: string): Promise<{ destroyed: string[]; notDestroyed: Record<string, CalendarSetError> }> {
    return this.calendars.batchDeleteCalendarEvents(eventIds, targetAccountId);
  }

  /**
   * Without `targetAccountId`, collects tasks from every calendar account, not
   * just the primary one, so tasks in calendars shared with the user show up
   * too. Shared tasks come back namespaced like shared events. (#1204)
   */
  getCalendarTasks(calendarIds?: string[], targetAccountId?: string): Promise<CalendarTask[]> {
    return this.calendars.getCalendarTasks(calendarIds, targetAccountId);
  }

  /**
   * One task with its recurrence overrides, or null when the server has no
   * such id. The task properties ask for the overrides already and have no
   * utcStart/utcEnd, so one get does, as in getAccountCalendarTasks.
   */
  getCalendarTask(taskId: string, targetAccountId?: string): Promise<CalendarTask | null> {
    return this.calendars.getCalendarTask(taskId, targetAccountId);
  }

  createCalendarTask(task: Partial<CalendarTask>, targetAccountId?: string): Promise<CalendarTask> {
    return this.calendars.createCalendarTask(task, targetAccountId);
  }

  /**
   * Updates a task and resolves to its id afterwards. Moving a task into a
   * calendar of another account (a shared calendar) recreates it there, so
   * the id changes. (#1204)
   */
  updateCalendarTask(taskId: string, updates: Partial<CalendarTask>, targetAccountId?: string): Promise<string> {
    return this.calendars.updateCalendarTask(taskId, updates, targetAccountId);
  }

  deleteCalendarTask(taskId: string, targetAccountId?: string): Promise<void> {
    return this.calendars.deleteCalendarTask(taskId, targetAccountId);
  }

  async probeFileNodeSupport(): Promise<boolean> {
    // Some servers support FileNode without advertising a specific capability.
    // Try a minimal FileNode/query to detect support at runtime.
    if (this.supportsFiles()) return true;
    // If the server advertises FileNode server-wide but this account's
    // accountCapabilities omits it, that's an explicit per-account denial (#563)
    // - don't probe (the probe would only confirm the revoked account can't use
    // it, or worse mislead). Only fall through for servers that don't advertise
    // the capability at all.
    if (this.hasCapability("urn:ietf:params:jmap:filenode")) return false;
    if (!this.apiUrl) return false;
    try {
      const accountId = this.getFilesAccountId();
      const response = await this.authenticatedFetch(this.apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          using: ["urn:ietf:params:jmap:core"],
          methodCalls: [call("FileNode/query", { accountId, filter: {}, limit: 1 }, "probe0")],
        }),
      });
      if (!response.ok) return false;
      const data = await response.json();
      return !!resultOf(answerAt(data), "FileNode/query");
    } catch {
      return false;
    }
  }

  private readonly files = new FileSteps(this.host);

  getFileNodes(ids: string[] | null, properties?: string[]): Promise<FileNode[]> {
    return this.files.getFileNodes(ids, properties);
  }

  listFileNodes(parentId: string | null): Promise<FileNode[]> {
    return this.files.listFileNodes(parentId);
  }

  /**
   * Fetch every FileNode in the account, files AND folders, to build the folder
   * hierarchy client-side from parentId links.
   *
   * IMPORTANT: this starts from `FileNode/get` with `ids: null` (return-all),
   * NOT `FileNode/query`. Before Stalwart 0.16.6, FileNode/query only returns
   * leaf files - it omits container (folder) nodes entirely - so a query-based
   * listing made every folder invisible (the whole account looked like a
   * single root file).
   */
  listAllFileNodes(): Promise<FileNode[]> {
    return this.files.listAllFileNodes();
  }

  /**
   * Fetch every FileNode the logged-in user can see across all connected and
   * shared accounts. Nodes owned by another principal (shared with the user)
   * are tagged with `isShared: true` and the owning `accountId`/`accountName`,
   * and their ids are namespaced `accountId:nodeId` so they don't collide with
   * the primary account's ids. Folders listed only as the way down to a shared
   * node are marked `discoverableOnly`. Mirrors getAllCalendars().
   */
  listAllFileNodesAcrossAccounts(): Promise<FileNode[]> {
    return this.files.listAllFileNodesAcrossAccounts();
  }

  /**
   * Add, update, or remove a principal's rights on a FileNode (file or folder).
   * Pass `rights: null` to revoke access. Mirrors setCalendarShare /
   * setAddressBookShare; Stalwart applies it via a `shareWith/{principalId}`
   * patch on FileNode/set.
   */
  setFileNodeShare(fileNodeId: string, principalId: string, rights: FileNodeRights | null, targetAccountId?: string): Promise<void> {
    return this.files.setFileNodeShare(fileNodeId, principalId, rights, targetAccountId);
  }

  /** Naming rules for new FileNodes in `accountId`, if the server publishes any. */
  getFileNameRules(accountId?: string): FileNameRules | null {
    return this.files.getFileNameRules(accountId);
  }

  /**
   * How deep a node may sit (`maxFileNodeDepth`: 64 on Stalwart 1.0), or
   * null for no limit (0.16 advertises null).
   */
  getMaxFileNodeDepth(accountId?: string): number | null {
    return this.files.getMaxFileNodeDepth(accountId);
  }

  createFileDirectory(name: string, parentId: string | null): Promise<FileNode> {
    return this.files.createFileDirectory(name, parentId);
  }

  /**
   * `size` is not sent: every server works it out from the blob, and
   * Stalwart 1.0 refuses a create whose size differs from the blob's.
   */
  copyBlobs(fromAccountId: string, blobIds: string[], toAccountId: string): Promise<Record<string, string>> {
    return this.files.copyBlobs(fromAccountId, blobIds, toAccountId);
  }

  createFileNode(name: string, blobId: string, type: string, _size: number, parentId: string | null): Promise<FileNode> {
    return this.files.createFileNode(name, blobId, type, _size, parentId);
  }

  updateFileNode(id: string, updates: Partial<Pick<FileNode, 'name' | 'parentId'>>): Promise<void> {
    return this.files.updateFileNode(id, updates);
  }

  replaceFileNodeBlob(id: string, blobId: string): Promise<void> {
    return this.files.replaceFileNodeBlob(id, blobId);
  }

  /**
   * Update many FileNodes in a single FileNode/set call. Returns the ids that
   * were updated and a map of id -> error for any the server rejected. Never
   * throws for per-node failures (only for a whole-method error).
   */
  updateFileNodes(updates: Record<string, Partial<Pick<FileNode, 'name' | 'parentId'>>>): Promise<{ updated: string[]; notUpdated: Record<string, string> }> {
    return this.files.updateFileNodes(updates);
  }

  destroyFileNodes(ids: string[]): Promise<{ destroyed: string[]; notDestroyed: string[] }> {
    return this.files.destroyFileNodes(ids);
  }

  /**
   * Copy a file, or a folder with everything in it, into `parentId` (which
   * may be in another account). A folder node carries no content, so creating
   * one "copy" node would only make an empty folder: the subtree is recreated
   * level by level.
   *
   * The copies point at the source's blobs. Stalwart lets anyone who may read
   * a FileNode use its blobId in any account, so this works both ways between
   * drives. Blob/copy reserved the content to the target account, which only
   * that account's members may use: copying into someone else's shared drive
   * failed with it.
   *
   * `listings` lets the copies of one paste share the trees they read.
   */
  copyFileNode(id: string, newName: string, parentId: string | null, listings?: FileNodeListings): Promise<FileNode> {
    return this.files.copyFileNode(id, newName, parentId, listings);
  }

  async downloadBlob(blobId: string, name?: string, type?: string, accountId?: string, options?: { kind?: DownloadKind }): Promise<void> {
    // The device policy of this client's account (lib/device-policy.ts) may forbid it.
    const kind = options?.kind ?? 'attachment';
    if (!downloadAllowed(kind, { client: this })) return;
    const blob = await this.fetchBlob(blobId, name, type, accountId);
    saveBlobAs(blob, name || 'download', { kind, subject: { client: this }, revokeAfterMs: 0 });
  }

  /**
   * Import a raw MIME message blob into the account. Pass `accountId` to
   * target a delegated account the caller has rights on (e.g. importing into
   * a shared mailbox owned by another user). When omitted, falls back to the
   * client's own primary account.
   */
  copyEmailAcrossAccounts(emailId: string, fromAccountId: string, toAccountId: string, destMailboxId: string, options?: { keepOriginal?: boolean }): Promise<string> {
    return this.submission.copyEmailAcrossAccounts(emailId, fromAccountId, toAccountId, destMailboxId, options);
  }

  importRawEmail(blob: Blob, mailboxIds: Record<string, boolean>, keywords?: Record<string, boolean>, accountId?: string, receivedAt?: string): Promise<string> {
    return this.submission.importRawEmail(blob, mailboxIds, keywords, accountId, receivedAt);
  }

  importUploadedEmails(entries: UploadedEmailImport[], accountId?: string): Promise<UploadedEmailImportResult[]> {
    return this.submission.importUploadedEmails(entries, accountId);
  }

  /** Submit an already-imported email for delivery. */
  submitEmail(emailId: string, identityId: string): Promise<void> {
    return this.submission.submitEmail(emailId, identityId);
  }

  /**
   * Import a raw S/MIME PGP/MIME message, move it to the Sent mailbox, and submit it.
   * Encapsulates the full import → update → submit flow.
   */
  sendRawEmail(blob: Blob, identityId: string, sentMailboxId: string, draftMailboxId?: string, delayedUntil?: string, envelopeRecipients?: string[], existingCopyId?: string, submission?: Pick<SubmissionSendOptions, 'requestDsn' | 'requireTls'>): Promise<SendEmailResult> {
    return this.submission.sendRawEmail(blob, identityId, sentMailboxId, draftMailboxId, delayedUntil, envelopeRecipients, existingCopyId, submission);
  }

  /**
   * Submit a raw email blob to the network via JMAP EmailSubmission without auto-archiving to Sent.
   */
  submitRawEmail(blob: Blob, identityId: string, delayedUntil?: string, envelopeRecipients?: string[], existingCopyId?: string, submission?: Pick<SubmissionSendOptions, 'requestDsn' | 'requireTls'>): Promise<SendEmailResult> {
    return this.submission.submitRawEmail(blob, identityId, delayedUntil, envelopeRecipients, existingCopyId, submission);
  }

  getScheduledEmails(limit = 50, position = 0): Promise<{ emails: ScheduledEmail[]; hasMore: boolean; total: number; totalByAccount?: Record<string, number>; nextPosition: number }> {
    return this.submission.getScheduledEmails(limit, position);
  }

  cancelEmailSubmission(submissionId: string, accountId?: string): Promise<void> {
    return this.submission.cancelEmailSubmission(submissionId, accountId);
  }

  rescheduleEmailSubmission(submissionId: string, emailId: string, identityId: string, delayedUntil: string, accountId?: string): Promise<SendEmailResult> {
    return this.submission.rescheduleEmailSubmission(submissionId, emailId, identityId, delayedUntil, accountId);
  }

  // The third parameter is intentionally unused: this restores an undo-send /
  // canceled-scheduled message to be a draft, so it should live in Drafts *only*.
  // A full mailboxIds replacement (rather than mailboxIds/<id> pointer patches)
  // both drops the Sent copy without needing its id and stays safe for numeric
  // mailbox ids — see mailboxIdsReplacement().
  //
  // `accountId` is the account the message lives in: one sent from a shared
  // or group identity lives in that account, with `draftMailboxId` that
  // account's Drafts. Email ids repeat across accounts, so restoring it
  // through the primary account would act on whatever primary message has
  // the same id.
  restoreEmailToDraft(emailId: string, draftMailboxId: string, _sentMailboxId?: string, accountId?: string): Promise<void> {
    return this.submission.restoreEmailToDraft(emailId, draftMailboxId, _sentMailboxId, accountId);
  }

  // ── EmailSubmission records ───────────────────────────────────────
  // Every send leaves an EmailSubmission record behind. Stalwart 1.0 counts
  // all of them, whatever their status or age, against a per-account limit
  // (`maxSubmissions`, 500 by default) and its own purge of old records never
  // runs, so an account that never removes them stops sending for good.
  // Destroying a record only removes the record - on 0.16 and 1.0 it neither
  // cancels nor stops the delivery - but a still-pending submission whose
  // record is gone can no longer be cancelled. So only records that can't be
  // cancelled any more are ever destroyed.

  /**
   * Destroy EmailSubmission records, in batches the server accepts. Callers
   * must only pass records that can no longer be cancelled.
   *
   * Resolves with the ids the server destroyed. Ids it no longer has count as
   * done; other failures are logged. Never rejects, so no send fails over it.
   */
  destroyEmailSubmissions(ids: string[], accountId?: string): Promise<string[]> {
    return this.submission.destroyEmailSubmissions(ids, accountId);
  }

  /**
   * Destroy, in every submission account, the records that can no longer be
   * cancelled: canceled ones, and final ones whose sendAt has passed (see
   * prunableSubmissionIds). That includes other clients' and other group
   * members' records - the limit is per account. EmailSubmission/query only
   * sees records whose sendAt is at most three days back, so older ones are
   * left to makeRoomForSubmission.
   *
   * Runs at most once per account every ten minutes unless `force` is set.
   * Resolves with the number of records destroyed; never rejects.
   */
  pruneEmailSubmissions(options: { force?: boolean } = {}): Promise<number> {
    return this.submission.pruneEmailSubmissions(options);
  }

  // ── PushSubscription (RFC 8620 §7.2, lib/jmap/core/push-subscriptions.ts) ──
  // Used by the PWA Web Push integration.

  listPushSubscriptions(): Promise<PushSubscription[]> {
    return pushSubscriptions.listPushSubscriptions(this.transport);
  }

  createPushSubscription(params: Parameters<typeof pushSubscriptions.createPushSubscription>[1]): Promise<string> {
    return pushSubscriptions.createPushSubscription(this.transport, params);
  }

  verifyPushSubscription(id: string, verificationCode: string): Promise<void> {
    return pushSubscriptions.verifyPushSubscription(this.transport, id, verificationCode);
  }

  updatePushSubscription(id: string, patch: Parameters<typeof pushSubscriptions.updatePushSubscription>[2]): Promise<void> {
    return pushSubscriptions.updatePushSubscription(this.transport, id, patch);
  }

  destroyPushSubscription(id: string): Promise<void> {
    return pushSubscriptions.destroyPushSubscription(this.transport, id);
  }

  private readonly archived = new ArchivedItemSteps(this.host);

  // ── Recover deleted items (Stalwart Enterprise, lib/recovery/archived-items.ts) ──

  advertisesArchivedItems(accountId?: string): boolean {
    return this.archived.advertisesArchivedItems(accountId);
  }

  /**
   * One page of the account's archived item ids, newest first. A request of
   * its own: without an Enterprise license Stalwart refuses it (`forbidden`),
   * and that must not take other calls down with it. The `accountId` filter
   * keeps an admin's answer to this account; a normal user is refused it
   * (`unsupportedFilter`) and asked again without it, once per account.
   */
  queryArchivedItemIds(accountId?: string, options: { position?: number; limit?: number; calculateTotal?: boolean } = {}): Promise<ArchiveQueryPage> {
    return this.archived.queryArchivedItemIds(accountId, options);
  }

  /** The account's deleted messages inside the days window, newest first, in pages (see listArchivedEmailsPaged). */
  listArchivedEmails(accountId?: string, options: { days?: number; startPosition?: number } = {}): Promise<ArchiveListResult> {
    return this.archived.listArchivedEmails(accountId, options);
  }

  /** Whether at least one deleted message of the account is inside the days window. */
  hasArchivedEmail(accountId?: string, options: { days?: number } = {}): Promise<boolean> {
    return this.archived.hasArchivedEmail(accountId, options);
  }

  restoreArchivedItems(ids: string[], accountId?: string): Promise<RestoreResult[]> {
    return this.archived.restoreArchivedItems(ids, accountId);
  }
}

/**
 * The host this client's domain modules read it through. A test builds a
 * module over it (new FileSteps(clientHostOf(client))) to stub one of the
 * module's own steps: a spy on the client catches only the calls that go
 * from one domain to another.
 */
export function clientHostOf(client: JMAPClient): ClientHost {
  return client['host'];
}
