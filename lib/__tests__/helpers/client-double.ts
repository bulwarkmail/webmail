// A complete JMAP client double for tests. Every method of IJMAPClient is
// there as a vi.fn: the sync ones answer like a plain single-account login
// (account "me", no extra capabilities), the async ones resolve to an empty
// answer (no folders, no mail) or undefined. Pass what the test needs as
// overrides; a function override is wrapped in vi.fn so its calls can be
// asserted on, any other value is taken as is. The optional getEmailChanges,
// parseEmailBlob and getEmailAttachments exist only when passed, as on a
// server without them.
import { vi, type Mock } from 'vitest';
import type { ClientFeature, IJMAPClient } from '@/lib/jmap/client-interface';

type Method = (...args: never[]) => unknown;
type SyncKey = { [K in keyof IJMAPClient]-?: NonNullable<IJMAPClient[K]> extends (...args: never[]) => Promise<unknown> ? never : K }[keyof IJMAPClient];
type OptionalKey = 'getEmailChanges' | 'parseEmailBlob' | 'getEmailAttachments';
type AsyncKey = Exclude<keyof IJMAPClient, SyncKey | OptionalKey>;

/** The double: an IJMAPClient whose methods are mocks. */
export type ClientDouble = IJMAPClient & { [K in Exclude<keyof IJMAPClient, OptionalKey>]: Mock };

/** Methods (or values) to use instead of the defaults; tests hand partial answers, so they are not type-checked. */
export type ClientOverrides = { [K in keyof IJMAPClient]?: unknown } & Record<string, unknown>;

const SYNC_DEFAULTS: Record<SyncKey, () => unknown> = {
  disconnect: () => undefined,
  getServerUrl: () => 'https://mail.example',
  getAuthHeader: () => 'Bearer test',
  updateAccessToken: () => undefined,
  upgradeToBearer: () => undefined,
  enableTotpReauth: () => undefined,
  updateBasicAuth: () => undefined,
  getAccountId: () => 'me',
  getUsername: () => 'me@example.com',
  getClientKind: () => 'server',
  hasClientFeature: () => false,
  getBasicPassword: () => null,
  isOfflineOnly: () => false,
  getSessionSnapshot: () => undefined,
  submissionAccountFor: () => 'me',
  keywordSortInverted: () => null,
  getSessionUsername: () => undefined,
  getCapabilities: () => ({}),
  hasCapability: () => false,
  getAccountCapability: () => undefined,
  hasAccountCapability: () => false,
  getAccountInfo: () => null,
  keepsServerTextOrder: () => false,
  getFileNameRules: () => null,
  getMaxFileNodeDepth: () => null,
  getMaxSizeUpload: () => 50_000_000,
  getMaxSizeAttachmentsPerEmail: () => 50_000_000,
  getMaxParticipantsPerEvent: () => null,
  getMaxCallsInRequest: () => 16,
  getMaxObjectsInGet: () => 500,
  getMaxObjectsInSet: () => 500,
  getMaxConcurrentRequests: () => 4,
  getMaxDelayedSend: () => 0,
  hasDelayedSend: () => false,
  getEventSourceUrl: () => null,
  supportsEmailSubmission: () => true,
  supportsQuota: () => false,
  supportsVacationResponse: () => false,
  accountSupports: () => false,
  supportsContacts: () => false,
  supportsCalendars: () => false,
  supportsSieve: () => false,
  supportsFiles: () => false,
  setupPushNotifications: () => false,
  closePushNotifications: () => undefined,
  hasSSEStream: () => false,
  onConnectionChange: () => undefined,
  onRateLimit: () => undefined,
  onCredentialsRefused: () => undefined,
  onAccessRefused: () => undefined,
  isAccessRefused: () => false,
  isRateLimited: () => false,
  getRateLimitRemainingMs: () => 0,
  onStateChange: () => undefined,
  getLastStates: () => ({}),
  setLastStates: () => undefined,
  hiddenMailboxIds: () => [],
  supportsAvailability: () => false,
  supportsShareNotifications: () => false,
  supportsMailboxSharing: () => false,
  sharesSeenWithKeywords: () => false,
  getEmailQuerySortOptions: () => null,
  supportsSubmissionExtension: () => false,
  getBlobDownloadUrl: () => 'https://mail.example/download',
  getContactsAccountId: () => 'me',
  supportsContactBlobMedia: () => false,
  rejectContactBlobMedia: () => undefined,
  getCalendarsAccountId: () => 'me',
  supportsCalendarBlobLinks: () => false,
  answeredFromDevice: () => false,
  supportsPrincipals: () => false,
  supportsBulwarkMetadata: () => false,
  advertisesBulwarkMetadata: () => false,
  advertisesPrivateBulwarkMetadata: () => false,
  getSharedAccounts: () => [],
  getSieveAccountId: () => 'me',
  getSieveAccounts: () => [],
  getSieveCapabilities: () => null,
  getFilesAccountId: () => 'me',
  advertisesArchivedItems: () => false,
};

/** Async methods whose empty answer is more than undefined. */
const ASYNC_DEFAULTS: Partial<Record<keyof IJMAPClient, () => unknown>> = {
  getMailboxes: () => [],
  getAllMailboxes: () => [],
  getEmails: () => ({ emails: [], hasMore: false, total: 0 }),
  getSomeEmails: () => [],
  getEmailFields: () => [],
  getThread: () => null,
  getThreads: () => [],
  getTagCounts: () => ({}),
  getScheduledEmails: () => ({ emails: [], total: 0, hasMore: false, nextPosition: 0 }),
  getQuota: () => null,
};

/** Every async method; the compiler keeps the list complete. */
const ASYNC_KEYS: Record<AsyncKey, true> = {
  getBlobsAsBase64: true,
  activateSieveScript: true, addEmailToMailbox: true, advancedSearchEmails: true, applyShareChanges: true,
  batchArchiveEmails: true, batchCreateCalendarEvents: true, batchDeleteCalendarEvents: true,
  batchDeleteEmails: true, batchMarkAsRead: true, batchMoveEmails: true, batchUpdateKeywords: true,
  cancelEmailSubmission: true, connect: true, copyBlobs: true, copyEmailAcrossAccounts: true,
  copyFileNode: true, createAddressBook: true, createCalendar: true, createCalendarEvent: true,
  createCalendarTask: true, createContact: true, createDraft: true, createFileDirectory: true,
  createFileNode: true, createIdentity: true, createMailbox: true, createPushSubscription: true,
  createSieveScript: true, createTeamNote: true, createTeamNotesFolder: true, deactivateSieveScript: true,
  deleteAddressBook: true, deleteCalendar: true, deleteCalendarEvent: true, deleteCalendarTask: true,
  deleteContact: true, deleteEmail: true, deleteIdentity: true, deleteMailbox: true, deleteSieveScript: true,
  destroyCalendarEventNotifications: true, destroyEmailSubmissions: true, destroyFileNodes: true,
  destroyPushSubscription: true, destroyShareNotifications: true, destroyTeamNote: true,
  discoverKeywords: true, downloadBlob: true, emptyMailbox: true, fetchBlob: true,
  fetchBlobArrayBuffer: true, fetchBlobAsObjectUrl: true, fetchBlobForTransfer: true,
  findPrincipalByEmail: true, getAccountOwners: true, getAddressBooks: true, getAllAddressBooks: true,
  getAllCalendars: true, getAllCalendarsWithFailures: true, getAllContacts: true, getAllMailboxes: true,
  getAllMailboxesWithState: true, getBulwarkMetadata: true, getCalendarEvent: true,
  getCalendarEventNotifications: true, getCalendarEvents: true, getCalendarTask: true,
  getCalendarTasks: true, getCalendars: true, getCategoryUnreadCounts: true, getContact: true,
  getContacts: true, getDraftThreads: true, getEmail: true, getEmailFields: true, getEmails: true,
  getEmailsInMailbox: true, getFileNodes: true, getIdentities: true, getKeywords: true,
  getMailboxChanges: true, getMailboxShareWith: true, getMailboxes: true, getMailboxesByIds: true,
  getParticipantIdentities: true, getPrincipalAvailability: true, getPrincipalTypes: true,
  getPrincipals: true, getPrincipalsAvailability: true, getQuota: true, getScheduledEmails: true,
  getShareNotifications: true, getShareTargets: true, getSieveScriptContent: true, getSieveScripts: true,
  getSomeEmails: true, getTagCounts: true, getTeamNotes: true, getThread: true, getThreadEmails: true,
  getThreads: true, getVacationResponse: true, hasArchivedEmail: true, importEmail: true,
  importRawEmail: true, importUploadedEmails: true, listAllFileNodes: true,
  listAllFileNodesAcrossAccounts: true, listArchivedEmails: true, listFileNodes: true, listPrincipals: true,
  listPushSubscriptions: true, markAllAsRead: true, markAsRead: true, markAsSpam: true,
  markMailboxAsRead: true, mayGetAvailability: true, migrateKeyword: true, moveEmail: true,
  moveMailboxContents: true, moveToTrash: true, parseCalendarEvents: true, patchBulwarkMetadata: true,
  ping: true, probeFileNodeSupport: true, pruneEmailSubmissions: true, queryAllCalendarEvents: true,
  queryArchivedItemIds: true, queryCalendarEvents: true, queryEmailFields: true, queryTeamNotes: true,
  reconnect: true, removeEmailsFromMailbox: true, removeKeyword: true, replaceFileNodeBlob: true,
  requestNetworkOnly: true, rescheduleEmailSubmission: true, resolveSendAccountId: true,
  restoreArchivedItems: true, restoreEmailToDraft: true, restoreEmails: true, searchContacts: true,
  searchEmails: true, searchSentRecipients: true, sendEmail: true, sendImipCancellation: true,
  sendImipInvitation: true, sendImipReply: true, sendRawEmail: true, sendReadReceipt: true,
  setAddressBookShare: true, setBulwarkMetadata: true, setCalendarShare: true, setDefaultAddressBook: true,
  setDefaultCalendar: true, setDefaultParticipantIdentity: true, setFileNodeShare: true, setKeyword: true,
  setMailboxShare: true, setMailboxShareWith: true, setVacationResponse: true, submitEmail: true,
  submitRawEmail: true, supportsSyntheticCalendarIds: true, toggleStar: true, undoSpam: true,
  updateAddressBook: true, updateBulwarkMetadata: true, updateCalendar: true, updateCalendarEvent: true,
  updateCalendarTask: true, updateContact: true, updateEmailKeywords: true, updateFileNode: true,
  updateFileNodes: true, updateIdentity: true, updateMailbox: true, updateMailboxes: true,
  updatePushSubscription: true, updateSieveScript: true, uploadBlob: true, validateSieveScript: true,
  verifyPushSubscription: true,
};

/** The method behind each feature a client may not offer. */
const FEATURE_METHODS: Record<ClientFeature, OptionalKey> = {
  emailChanges: 'getEmailChanges',
  listAttachments: 'getEmailAttachments',
  parseEmailBlob: 'parseEmailBlob',
};

/** The getAllMailboxesWithState mocks made from getAllMailboxes. */
const DERIVED = new WeakSet<object>();

/** A client double with every IJMAPClient method, as a plain object: spreading it keeps them all. */
export function makeClientDouble(overrides: ClientOverrides = {}): ClientDouble {
  const double: Record<string, unknown> = {};
  for (const [key, answer] of Object.entries(SYNC_DEFAULTS)) double[key] = vi.fn(answer);
  for (const key of Object.keys(ASYNC_KEYS)) {
    const empty = (ASYNC_DEFAULTS as Record<string, (() => unknown) | undefined>)[key];
    double[key] = vi.fn(async () => empty?.());
  }
  for (const [key, value] of Object.entries(overrides)) {
    double[key] = typeof value === 'function' && !vi.isMockFunction(value) ? vi.fn(value as Method) : value;
  }
  // A feature is offered exactly when the test passed its method.
  if (!('hasClientFeature' in overrides)) {
    double.hasClientFeature = vi.fn((feature: ClientFeature) => typeof double[FEATURE_METHODS[feature]] === 'function');
  }
  // As on the real client: the folder list with its states is getAllMailboxes
  // plus the states, so a test that only gives the folders also covers it
  // (also in a double spread from another one).
  if (!('getAllMailboxesWithState' in overrides) || DERIVED.has(overrides.getAllMailboxesWithState as object)) {
    const withState = vi.fn(async () => ({ mailboxes: await (double.getAllMailboxes as () => Promise<unknown>)(), states: {} }));
    DERIVED.add(withState);
    double.getAllMailboxesWithState = withState;
  }
  return double as unknown as ClientDouble;
}
