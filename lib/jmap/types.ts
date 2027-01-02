import type { JmapShareNotification } from './core/notifications';
import type { JmapEmailAddress, JmapIdentity, JmapVacationResponse } from './core/identities';
import type { JmapDeliveryStatus, JmapEmailSubmission } from './core/submission';
import type { JmapFileNode, JmapFileNodeRights, JmapFileNodeType } from './core/files';
import type { JcalProperty, JmapCalendar, JmapCalendarAbsoluteTrigger, JmapCalendarEvent, JmapCalendarEventAlert, JmapCalendarEventFilter, JmapCalendarEventNotification, JmapCalendarLink, JmapCalendarLocation, JmapCalendarNDay, JmapCalendarOffsetTrigger, JmapCalendarParticipant, JmapCalendarParticipantIdentity, JmapCalendarRecurrenceRule, JmapCalendarRelation, JmapCalendarRights, JmapTask, JmapTaskICalendar } from './core/calendars';
export type { JcalProperty, JmapTaskICalendar };
import type { JmapEmail, JmapEmailBodyPart, JmapEmailBodyValue, JmapMailbox, JmapMailboxRights, JmapThread } from './core/mail';
import type { JmapBusyPeriod, JmapPrincipal } from './core/principals';
import type { JmapAddressBook, JmapAddressBookRights, JmapContactCardProperties, JmapContactName, JmapContactPhone, JmapContactOnlineService, JmapContactAddress, JmapContactMedia, JmapContactAnniversary, JmapContactPersonalInfo, JmapContactRelation, JmapNameComponent, JmapAddressComponent, JmapPartialDate, JmapTimestamp, JmapAnniversaryDate } from './core/contacts';


/**
 * A session-visible account (the user's own primary account plus any
 * shared/group accounts delegated to them), tagged with the capabilities it
 * advertises. Produced by client.getSharedAccounts(); drives the settings
 * "Shared with me" list and the scoped-settings tab gating.
 */
export interface SharedAccount {
  id: string;
  name: string;
  isPrimary: boolean;
  capabilities: {
    mail: boolean;
    sieve: boolean;
    calendars: boolean;
    contacts: boolean;
    filenode: boolean;
  };
}

/**
 * One account as the JMAP session describes it (RFC 8620 §2), unflattened:
 * the raw per-account capability objects rather than SharedAccount's
 * booleans, for callers that need a capability's fields.
 */
export interface AccountInfo {
  /** Stalwart names an account after its principal's address, a group's too. */
  name: string;
  isPersonal: boolean;
  isReadOnly: boolean;
  accountCapabilities: Record<string, unknown>;
}

export interface Email extends JmapEmail {
  from?: EmailAddress[];
  to?: EmailAddress[];
  cc?: EmailAddress[];
  bcc?: EmailAddress[];
  replyTo?: EmailAddress[];
  subject?: string;
  sentAt?: string;
  preview?: string;
  // Server-side search highlighting (SearchSnippet/get, RFC 8621 §5): the
  // subject / body excerpt with the matched terms in <mark>, set on search
  // hits only. See lib/search-snippet.ts.
  searchSnippet?: { subject: string | null; preview: string | null };
  /** A search row only the local store found. It's no sign of new mail, whatever its date (lib/jmap/search-merge.ts). */
  foundLocally?: boolean;
  textBody?: EmailBodyPart[];
  htmlBody?: EmailBodyPart[];
  bodyValues?: Record<string, JmapEmailBodyValue>;
  attachments?: Attachment[];
  // Extended header information
  messageId?: string;
  inReplyTo?: string[];
  references?: string[];
  headers?: Record<string, string | string[]>;
  /** High or low priority from X-Priority / Importance, set by list fetches (lib/message-priority.ts). */
  priority?: 'high' | 'low';
  // Security headers parsed
  authenticationResults?: AuthenticationResults;
  /** See authenticationResultsOnReceipt (lib/email-headers.ts); set by the full message fetch. */
  authenticationResultsOnReceipt?: boolean;
  /**
   * The message carries Authentication-Results, but none this server can be
   * shown to have written (authenticationResultsOnReceipt), or it came from
   * an imported file: they were left out of authenticationResults, so they
   * give no verdict either way.
   */
  authenticationResultsIgnored?: boolean;
  /** Handed in on this server (isHandedInHere in lib/email-headers.ts): true from a list fetch, false for a message read from a file, else read from `headers`. */
  handedInHere?: boolean;
  spamScore?: number;
  spamStatus?: string;
  spamLLM?: {
    verdict: string;
    explanation: string;
  };
  // S/MIME support
  blobId?: string;
  bodyStructure?: EmailBodyPart;
  // Unified mailbox support - set when displaying emails from multiple accounts.
  // `accountId` is a DISPLAY-only reference (avatar color / label / badge) and may
  // hold either an AccountEntry.id (personal) or the JMAP owner id (shared). For
  // resolving the client + JMAP routing use the two dedicated fields below, which
  // are always set on aggregated emails and unambiguous.
  accountId?: string;
  accountLabel?: string;
  // AccountEntry.id of the logged-in client through which this email is reachable.
  // Always a real login key → `useAuthStore.getClientForAccount(...)` resolves it.
  // For personal sources this equals the account itself; for shared/group sources
  // it is the delegating login (the shared account has no own login).
  sourceClientAccountId?: string;
  // JMAP account id of the email's owning account (personal: the client's primary;
  // shared/group: the owner account). Always safe to pass as the JMAP `accountId`
  // argument — equal to the client's primary for personal sources, so it is a no-op
  // there, and triggers owner-scoped routing + mailbox-id namespacing for shared.
  sourceAccountId?: string;
  // Name of the email's originating folder, stamped for the aggregate "All …"
  // views (All Mail, unified, cross-account) so the list can show where each
  // message lives. Transient/client-only, not part of the JMAP object.
  sourceFolder?: string;
  // Role of that folder, so the list names it as the sidebar does ("Sent", not "Sent Items").
  sourceFolderRole?: string;
  // Client-only scheduled-send metadata, populated from EmailSubmission/query.
  scheduledSendAt?: string;
  emailSubmissionId?: string;
  scheduledIdentityId?: string;
  scheduledUndoStatus?: 'pending' | 'final' | 'canceled';
  scheduledDeliveryStatus?: Record<string, DeliveryStatus>;
  /**
   * JMAP account that owns the EmailSubmission. Set when the scheduled send
   * lives in a shared/group account rather than the primary submission
   * account, so cancel/reschedule can be routed back to it.
   */
  scheduledAccountId?: string;
  isScheduled?: boolean;
  isSmimeScheduled?: boolean;
  /**
   * Client-only: a reply just sent, shown in the open conversation before the
   * server's copy is read back (lib/held-send.ts).
   */
  sentEcho?: boolean;
}

export interface SendEmailResult {
  scheduled: boolean;
  /** A time chosen in Schedule send, including within the Undo delay. */
  scheduledByUser?: boolean;
  /**
   * Kept in the offline outbox (#523), not sent yet: it goes out once the
   * server can be reached again. Nothing else is set then.
   */
  queued?: boolean;
  /** The outbox entry, when queued (see lib/offline/offline-mode.ts afterOutboxSend). */
  outboxId?: number;
  emailId?: string;
  emailSubmissionId?: string;
  sendAt?: string;
  isSmime?: boolean;
  /**
   * JMAP account the EmailSubmission was created in. Differs from the primary
   * submission account when sending from a shared/group identity, and lets a
   * later undo / send-now / cancel address the right account without having to
   * search for it.
   */
  submissionAccountId?: string;
  /**
   * JMAP account the sent message (`emailId`) lies in: a shared or group
   * account when sent from its identity. Ids repeat across accounts, so the
   * id alone does not name the message.
   */
  emailAccountId?: string;
  /**
   * Set when the submission succeeded but a post-send step was rejected
   * (the implicit onSuccessUpdateEmail filing patch, or destroying the
   * old draft). The mail left the server - callers should warn, not fail.
   */
  filingError?: string;
  linkedSignatureImages?: string[];
  /**
   * Recipients the server refused while accepting the submission (its
   * deliveryStatus says delivered "no"). The message went out to the others
   * only - callers should name these instead of reporting a plain success.
   * When it refused every one, the send throws RecipientsRejectedError
   * instead.
   */
  rejectedRecipients?: RejectedRecipient[];
}

/** A recipient refused at submission, with the SMTP reply the server gave. */
export interface RejectedRecipient {
  email: string;
  /** The server's SMTP reply, e.g. "550 5.1.2 Relay not allowed."; empty when it gave none. */
  smtpReply: string;
}

export interface ScheduledEmail extends Email {
  scheduledSendAt: string;
  emailSubmissionId: string;
  scheduledIdentityId: string;
  scheduledUndoStatus: 'pending' | 'final' | 'canceled';
  scheduledDeliveryStatus?: Record<string, DeliveryStatus>;
  scheduledAccountId?: string;
  isScheduled: true;
  isSmimeScheduled: boolean;
}

export interface AuthenticationResults {
  spf?: {
    result: 'pass' | 'fail' | 'softfail' | 'neutral' | 'none' | 'temperror' | 'permerror';
    domain?: string;
    ip?: string;
    /**
     * All SPF results when the server evaluated multiple identities (HELO and
     * MAIL FROM). Present only when more than one result was found; `result`
     * above is the most severe of these.
     */
    all?: Array<{
      result: 'pass' | 'fail' | 'softfail' | 'neutral' | 'none' | 'temperror' | 'permerror';
      domain?: string;
      identity?: 'helo' | 'mailfrom';
    }>;
  };
  dkim?: {
    result: 'pass' | 'fail' | 'policy' | 'neutral' | 'temperror' | 'permerror';
    domain?: string;
    selector?: string;
    /**
     * Every DKIM result when the message carried more than one signature;
     * `result` above is the first.
     */
    all?: Array<{
      result: 'pass' | 'fail' | 'policy' | 'neutral' | 'temperror' | 'permerror';
      domain?: string;
      selector?: string;
    }>;
  };
  dmarc?: {
    result: 'pass' | 'fail' | 'none';
    policy?: 'reject' | 'quarantine' | 'none';
    domain?: string;
  };
  iprev?: {
    result: 'pass' | 'fail';
    ip?: string;
  };
}

export interface EmailAddress extends JmapEmailAddress {}

export interface EmailBodyPart extends JmapEmailBodyPart {
  subParts?: EmailBodyPart[];
}

export interface Attachment {
  partId: string;
  blobId: string;
  size: number;
  name?: string;
  type: string;
  charset?: string;
  cid?: string;
  disposition?: string;
  /**
   * The app shows this picture at its place between the parts of the body
   * (joinedBody); the sender's HTML doesn't refer to it. It is a file like
   * any other: listed, saved and sent along, whatever the body shows.
   */
  placed?: true;
}

/** The folders a message is in, by their ids, each with its role (null: none). */
export type EmailPlace = Record<string, string | null>;

export interface Mailbox extends JmapMailbox {
  originalId?: string; // Original JMAP ID (for shared mailboxes)
  parentId?: string;
  role?: string;
  sortOrder: number;
  totalEmails: number;
  unreadEmails: number;
  totalThreads: number;
  unreadThreads: number;
  myRights: MailboxRights;
  isSubscribed: boolean;
  // Sharing (urn:ietf:params:jmap:mail:share): principalId -> rights. Only
  // present when explicitly requested (see getMailboxShareWith).
  shareWith?: Record<string, MailboxRights> | null;
  // Shared folder support
  accountId?: string;
  accountName?: string;
  isShared?: boolean;
}

// Mailbox rights (RFC 8621 §2 myRights; `mayShare` from the mail:share
// extension). Also the value type of Mailbox.shareWith.
export interface MailboxRights extends JmapMailboxRights {}

/**
 * Every right on a mailbox but sharing it: the user's own folders, and the
 * rights assumed for a folder the server lists without `myRights`.
 */
export const DEFAULT_MAILBOX_RIGHTS: Readonly<MailboxRights> = {
  mayReadItems: true,
  mayAddItems: true,
  mayRemoveItems: true,
  maySetSeen: true,
  maySetKeywords: true,
  mayCreateChild: true,
  mayRename: true,
  mayDelete: true,
  maySubmit: true,
};

export interface Thread extends JmapThread {}

// Thread grouping for UI display
export interface ThreadGroup {
  threadId: string;          // JMAP thread id - unique only within its account; use for Thread/get
  threadKey: string;         // Client-side identity, unique across accounts (see threadKeyFor)
  emails: Email[];           // Emails in this thread (sorted by receivedAt desc)
  latestEmail: Email;        // Most recent email
  participantNames: string[];// Unique participant names
  hasUnread: boolean;        // Any unread emails in thread
  hasStarred: boolean;       // Any starred emails in thread
  hasPinned: boolean;        // Any pinned emails in thread ($pinned keyword)
  hasAttachment: boolean;    // Any email has attachment
  hasAnswered: boolean;      // Any email has been replied to
  hasForwarded: boolean;     // Any email has been forwarded
  emailCount: number;        // Total emails in thread
}

export interface Identity extends JmapIdentity {
  // See `Calendar.localAccountId` - set when the Pro shell aggregates
  // identities from multiple connected accounts so we can route sends
  // back through the owning JMAP client. `accountName` is the
  // user-facing label for the dropdown's optgroup.
  localAccountId?: string;
  accountName?: string;
}

// RFC 9553 JSContact / RFC 9610 JMAP for Contacts

export interface ContactCard extends JmapContactCardProperties {
  originalId?: string;
  addressBookIds: Record<string, boolean>;
  accountId?: string;
  accountName?: string;
  isShared?: boolean;
  // Local account-store ID - set when the Pro shell aggregates contacts
  // from multiple connected accounts. See `Calendar.localAccountId`.
  localAccountId?: string;
  // Client-side flat views of `calendars`, `schedulingAddresses` and the
  // `directories` entry (vCard CALURI / FBURL / CALADRURI / SOURCE). They are
  // not RFC 9553 properties; lib/jmap/contact-wire.ts maps them.
  calendarUri?: string;
  schedulingUri?: string;
  freeBusyUri?: string;
  source?: string;
}

export type ContactName = JmapContactName;

export type NameComponent = JmapNameComponent;

export type ContactPhone = JmapContactPhone;

export type ContactOnlineService = JmapContactOnlineService;

export type AddressComponent = JmapAddressComponent;

export type ContactAddress = JmapContactAddress;

// RFC 9553 Media. The bytes are either at `uri` (an https or data: URI) or in
// a blob: Stalwart 1.0 returns every embedded PHOTO, LOGO and SOUND as a
// `blobId` without `uri`, while 0.16 returns them as data: URIs.
export type ContactMedia = JmapContactMedia;

export type PartialDate = JmapPartialDate;

export type Timestamp = JmapTimestamp;

export type AnniversaryDate = JmapAnniversaryDate;

export type ContactAnniversary = JmapContactAnniversary;

export type ContactPersonalInfo = JmapContactPersonalInfo;

export type ContactRelation = JmapContactRelation;

export interface AddressBook extends JmapAddressBook {
  originalId?: string;
  myRights?: AddressBookRights;
  shareWith?: Record<string, AddressBookRights> | null;
  accountId?: string;
  accountName?: string;
  isShared?: boolean;
  // See `Calendar.localAccountId` - same purpose for address books.
  localAccountId?: string;
}

export interface AddressBookRights extends JmapAddressBookRights {}

// JMAP Principals (RFC 9670)
export interface Principal extends JmapPrincipal {
  accountId?: string;
}

/**
 * How complete a principal listing is:
 * - `ok`: the whole directory;
 * - `restricted`: the server refused to list its directory (Stalwart 1.0 with
 *   directory queries off, or a role without the permission). The principals
 *   are what Principal/get without ids still returns, on 1.0 the user's own
 *   account, their groups and the accounts that shared something with them;
 * - `error`: the listing failed part-way; the principals are what arrived.
 */
export type PrincipalDirectoryStatus = 'ok' | 'restricted' | 'error';

export interface PrincipalListing {
  principals: Principal[];
  status: PrincipalDirectoryStatus;
  /**
   * With `restricted`: the administrator turned directory queries off, as
   * Stalwart 1.0 says in its refusal, rather than the user's role lacking
   * the permission. 0.16 has no such refusal over JMAP.
   */
  directoryQueriesOff?: boolean;
  /** The admin policy's domain rule was applied without all of the account's own domains, so entries may be missing. */
  incomplete?: boolean;
}

/**
 * One busy interval from Principal/getAvailability (RFC 9670 §2.5 /
 * draft-ietf-jmap-calendars). `busyStatus` null means the server did not
 * classify the period (treated as busy).
 */
export interface BusyPeriod extends JmapBusyPeriod {}

/**
 * One principal's answer to Principal/getAvailability: its busy periods, or
 * the JMAP error type the call was refused with (`forbidden`, `rateLimit`,
 * `notFound`, ...).
 */
export type PrincipalAvailability = { periods: BusyPeriod[] } | { error: string };

export interface VacationResponse extends JmapVacationResponse {}

export interface EmailSubmission extends JmapEmailSubmission {
  envelope: {
    mailFrom: EmailAddress;
    rcptTo: EmailAddress[];
  };
  deliveryStatus?: Record<string, DeliveryStatus>;
}

export type DeliveryStatus = JmapDeliveryStatus;

// JMAP Calendar Types (RFC 8984 JSCalendar + RFC 9553 JMAP Calendars)

export interface Calendar extends JmapCalendar {
  originalId?: string;
  accountId?: string;
  accountName?: string;
  isShared?: boolean;
  // Local account-store ID (per JMAP server connection). Populated when the
  // Pro shell aggregates calendars from multiple connected accounts so we
  // can route mutations to the right client. Distinct from `accountId`
  // which is the JMAP server's own account UUID.
  localAccountId?: string;
  // The server's own color, kept next to a local override so the sidebar can
  // tell whether dropping the override brings it back or picks a new one.
  serverColor?: string | null;
  // True when the calendar holds only tasks (VTODO) and no events, so it is
  // hidden from the event calendar UI while remaining available to the tasks
  // view (#761). Undefined means "not determined" (treated as not tasks-only).
  isTasksOnly?: boolean;
  // True when the calendar can't take events at all: its CalDAV component set
  // names only VTODO, or it was made here for tasks alone. A tasks-only
  // calendar without it just holds no event yet.
  refusesEvents?: boolean;
  // True when the calendar's CalDAV component set leaves out VTODO, so the
  // server refuses tasks in it.
  refusesTasks?: boolean;
  // True for a calendar made here to hold tasks ("Tasks", or "Events and
  // tasks"). The server doesn't say which components a calendar takes, so
  // while such a calendar is empty nothing else tells it from an events
  // calendar (#1595). Kept in the browser (calendar-store taskCalendarKinds).
  takesTasks?: boolean;
  // A company calendar the admin set (lib/company-calendars.ts): a read-only
  // calendar that exists only in the browser.
  isCompany?: boolean;
}

/**
 * iCalendar component types a calendar advertises through the CalDAV
 * supported-calendar-component-set. Sync clients such as DAVx5 use it to
 * decide whether a collection is offered to calendar apps, todo apps, or both
 * (#760). Only settable while the collection is created.
 */
export type CalendarComponentType = 'VEVENT' | 'VTODO';

export interface CreateCalendarOptions {
  /** Component set for the new calendar; defaults to events only (VEVENT). */
  components?: CalendarComponentType[];
}

export type CalendarRights = JmapCalendarRights;

export interface CalendarEvent extends JmapCalendarEvent {
  originalId?: string;
  originalCalendarIds?: Record<string, boolean>;
  accountId?: string;
  accountName?: string;
  isShared?: boolean;
  // See `Calendar.localAccountId` - same purpose for events.
  localAccountId?: string;
  recurrenceOverrides: Record<string, Partial<CalendarEvent>> | null;
}

export type CalendarParticipant = JmapCalendarParticipant;

export type CalendarRecurrenceRule = JmapCalendarRecurrenceRule;

export type CalendarNDay = JmapCalendarNDay;

export type { GuestAnswer, GuestAnswerOutcome, GuestAnswerReport, InvitationTakeOver } from './core/calendars';
export type CalendarEventAlert = JmapCalendarEventAlert;

export type CalendarOffsetTrigger = JmapCalendarOffsetTrigger;

export type CalendarAbsoluteTrigger = JmapCalendarAbsoluteTrigger;

export type CalendarLocation = JmapCalendarLocation;

export type CalendarLink = JmapCalendarLink;

export type CalendarRelation = JmapCalendarRelation;

export interface CalendarTask extends JmapTask {
  /** Client-only, on an occurrence the calendar expanded: its LocalDateTime key in the series' recurrenceOverrides. */
  recurrenceId?: string;
  /** Client-only, on an occurrence the calendar expanded: the id of the task it repeats. */
  seriesId?: string;
  recurrenceOverrides?: Record<string, Partial<CalendarTask> & { excluded?: boolean }> | null;
  // Client-only, set on tasks from a shared calendar account. Their `id` and
  // `calendarIds` are namespaced `accountId:id` like shared events.
  originalId?: string;
  accountId?: string;
  isShared?: boolean;
  /** Client-only: the login the task belongs to while the calendar shows several (pim-12). */
  localAccountId?: string;
}

export type CalendarParticipantIdentity = JmapCalendarParticipantIdentity;

export interface CalendarEventNotification extends JmapCalendarEventNotification {
  event?: CalendarEvent;
  /** Set for a notification from a shared account, whose `id` is scoped to it; `calendarEventId` is not. */
  accountId?: string;
  accountName?: string;
  isShared?: boolean;
}

export type CalendarEventFilter = JmapCalendarEventFilter;

export type ShareNotification = JmapShareNotification;

/**
 * A `Foo/changes` response (RFC 8620 §5.2) as consumed by the stores' delta
 * sync. `updatedProperties` is set when the server can tell that only those
 * properties changed on the updated records (Stalwart reports the four
 * Mailbox counters this way).
 */
export interface CollectionChanges {
  oldState: string;
  newState: string;
  hasMoreChanges: boolean;
  created: string[];
  updated: string[];
  destroyed: string[];
  updatedProperties: string[] | null;
}

// JMAP FileNode types (draft-ietf-jmap-filenode / Stalwart implementation)

export type FileNodeType = JmapFileNodeType;

export interface FileNode extends JmapFileNode {
  // True when this node was fetched from another principal's account that was
  // shared with the logged-in user (mirrors Calendar.isShared / AddressBook.isShared).
  isShared?: boolean;
  // A folder of another account that is listed only because something below
  // it was shared with the user (Stalwart 1.0): name and place in the tree,
  // no dates, no rights. It leads to the shared node but is not shown itself.
  discoverableOnly?: boolean;
  // Owning account's JMAP id and display name, set when aggregating nodes
  // across connected/shared accounts so mutations route to the right account.
  accountId?: string;
  accountName?: string;
  // Local account-store id (per JMAP connection) in multi-account contexts.
  // See Calendar.localAccountId.
  localAccountId?: string;
}

export type FileNodeRights = JmapFileNodeRights;

// Unified mailbox virtual IDs and types
export type UnifiedMailboxRole = 'inbox' | 'sent' | 'drafts' | 'trash' | 'archive' | 'junk';

export const UNIFIED_MAILBOX_IDS: Record<UnifiedMailboxRole, string> = {
  inbox: '__unified_inbox__',
  sent: '__unified_sent__',
  drafts: '__unified_drafts__',
  trash: '__unified_trash__',
  archive: '__unified_archive__',
  junk: '__unified_junk__',
};

export const UNIFIED_ROLE_BY_ID: Record<string, UnifiedMailboxRole> = Object.fromEntries(
  Object.entries(UNIFIED_MAILBOX_IDS).map(([role, id]) => [id, role as UnifiedMailboxRole])
) as Record<string, UnifiedMailboxRole>;

export function isUnifiedMailboxId(id: string): boolean {
  return id in UNIFIED_ROLE_BY_ID;
}

/**
 * Cross views shown in the unified ("Unified Mailbox") section: All mail /
 * Unread / Starred. Each merges messages across the account boundary (the active
 * account + its shared folders by default, or every logged-in account when the
 * cross-account sub-option is on), narrowed by the user's folder selection (see
 * `allMailFolderIds`). Distinct from the per-role unified ids (one role across
 * accounts).
 */
type StandardCrossView = 'unread' | 'starred' | 'all';
export type CustomView = `__custom_unified__${string}`;
export type CrossView = StandardCrossView | CustomView;

export function customViewId(name: string): CustomView {
  return `__custom_unified__${name}`;
}

export function isCustomView(id: string): id is CustomView {
  return id.startsWith('__custom_unified__') && id.length > '__custom_unified__'.length;
}

export function customViewName(view: CustomView): string {
  return view.slice('__custom_unified__'.length);
}

export function crossViewId(view: CrossView): string {
  return isCustomView(view) ? view : CROSS_VIEW_IDS[view];
}

export function crossViewForId(id: string): CrossView | undefined {
  return isCustomView(id) ? id : Object.hasOwn(CROSS_VIEW_BY_ID, id) ? CROSS_VIEW_BY_ID[id] : undefined;
}

/** The merged view a virtual folder id stands for, as the store has it; nothing for a folder's id. */
export function mergedViewOf(id: string): { isUnifiedView: true; crossView: CrossView | null; unifiedRole: UnifiedMailboxRole | null } | undefined {
  const crossView = crossViewForId(id) ?? null;
  const unifiedRole = Object.hasOwn(UNIFIED_ROLE_BY_ID, id) ? UNIFIED_ROLE_BY_ID[id] : null;
  return crossView || unifiedRole ? { isUnifiedView: true, crossView, unifiedRole } : undefined;
}

export const CROSS_VIEW_IDS: Record<StandardCrossView, string> = {
  unread: '__cross_unread__',
  starred: '__cross_starred__',
  all: '__cross_all__',
};

export const CROSS_VIEW_BY_ID: Record<string, CrossView> = Object.fromEntries(
  Object.entries(CROSS_VIEW_IDS).map(([view, id]) => [id, view as CrossView])
) as Record<string, CrossView>;

export function isCrossViewId(id: string): boolean {
  return crossViewForId(id) !== undefined;
}

/**
 * Mailbox roles excluded from the cross-account views. Everything else (inbox
 * and custom/no-role folders) is included. `all` (RFC 6154 \All) holds every
 * message, so including it would bring back sent/archive mail and count inbox
 * unread twice.
 */
export const CROSS_EXCLUDED_ROLES: ReadonlySet<string> = new Set([
  'junk', 'sent', 'archive', 'trash', 'drafts', 'all',
]);
