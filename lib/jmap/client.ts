import { invoke, call, type SetMethod } from "./core/batch";
import { recordJmapCall, reportJmapFailure } from "@/lib/error-reporting/client";
import { getDesktopBridge } from '@/lib/desktop/bridge';
import { onConnectionsReset } from '@/lib/desktop/connections-reset';
import { desktopJmapBase, desktopJmapOrigin, isDesktopProxiedServer, withDesktopBlobType } from '@/lib/desktop/jmap-route';
import { downloadAllowed, saveBlobAs, type DownloadKind } from "@/lib/download-guard";
import type { SharedAccount } from "./types";
import type { ClientFeature, ClientKind } from "./client-interface";
import { FirstTouchGate } from "./first-touch-gate";
import { debug } from "@/lib/debug";
import { JmapCore } from "./core/client";
import type { JmapCoreHooks, PageLifecycle } from "./core/session";
import type { BlobFetchOptions } from "./core/blobs";
import {
  createDomains,
  installDomains,
  installLazyDomain,
  installLazyTransportCalls,
  type AsyncDomainMethods,
  type AsyncMethods,
  type DomainMethods,
} from "./client-domains";
import type { ClientHost } from "./client-host";
import { IdentitySteps } from "./identity-calls";
import { MetadataSteps } from "./metadata";
import { MessageWriteSteps } from "./mail-writes";
import { KeywordSteps } from "./mail-keywords";
import { MailSearchSteps } from "./mail-search";
import { MailListSteps } from "./mail-lists";
import { MailboxSteps } from "./mailboxes";
import { ClientCapabilitySteps, fileUsingForClient } from "./client-capabilities";
import type { AddressBookSteps } from "./address-books";
import type { ArchivedItemSteps } from "./archived-items";
import type { CalendarSteps } from "./calendars";
import type { FileSteps } from "./files";
import type { ImipSteps } from "./imip-sending";
import type { PrincipalSteps } from "./principal-calls";
import type { ShareSteps } from "./shares";
import type { SubmissionSteps } from "./submission";
import type { TeamNoteSteps } from "./team-notes";
import type * as sieve from "./core/sieve";
import * as quota from "./core/quota";
import type * as pushSubscriptions from "./core/push-subscriptions";
import { CALENDARS_CAPABILITY, type JmapSession } from "./core/protocol";
import { answerAt, resultOf } from "./core/calls";

import type { AccountInfo } from "./types";
import { offlineInterceptor } from "./offline-hooks";
import { toInertBlob } from "@/lib/file-preview";
import { IS_LITE_STALWART } from "@/lib/lite";
import { toStorageQuota, type StorageQuota } from "@/lib/quota";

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
    // Stalwart answers a login without its second factor with 402, titled
    // "MFA code required".
    sessionError: async (response) => {
      if (response.status !== 402) return null;
      try {
        const body = await response.json();
        const title = body?.title?.toLowerCase() ?? '';
        if (title.includes('mfa')) return new Error('TOTP_REQUIRED');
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

const domains = {
  lists: MailListSteps,
  search: MailSearchSteps,
  mailboxes: MailboxSteps,
  keywords: KeywordSteps,
  writes: MessageWriteSteps,
  identitySteps: IdentitySteps,
  metadata: MetadataSteps,
  capabilities: ClientCapabilitySteps,
};

const lazyLoaders = {
  submission: () => import("./submission").then((m) => m.SubmissionSteps),
  addressBooks: () => import("./address-books").then((m) => m.AddressBookSteps),
  imipSteps: () => import("./imip-sending").then((m) => m.ImipSteps),
  calendars: () => import("./calendars").then((m) => m.CalendarSteps),
  principalSteps: () => import("./principal-calls").then((m) => m.PrincipalSteps),
  shares: () => import("./shares").then((m) => m.ShareSteps),
  teamNotes: () => import("./team-notes").then((m) => m.TeamNoteSteps),
  files: () => import("./files").then((m) => m.FileSteps),
  archived: () => import("./archived-items").then((m) => m.ArchivedItemSteps),
} as const;

type LazyDomainInstances = {
  submission: SubmissionSteps;
  addressBooks: AddressBookSteps;
  imipSteps: ImipSteps;
  calendars: CalendarSteps;
  principalSteps: PrincipalSteps;
  shares: ShareSteps;
  teamNotes: TeamNoteSteps;
  files: FileSteps;
  archived: ArchivedItemSteps;
};

const SUBMISSION_METHODS: readonly (keyof AsyncMethods<SubmissionSteps> & string)[] = [
  'createDraft', 'sendEmail', 'sendReadReceipt', 'resolveSendAccountId',
  'copyEmailAcrossAccounts', 'importRawEmail', 'importUploadedEmails',
  'submitEmail', 'sendRawEmail', 'submitRawEmail', 'getScheduledEmails',
  'cancelEmailSubmission', 'rescheduleEmailSubmission', 'restoreEmailToDraft',
  'destroyEmailSubmissions', 'pruneEmailSubmissions',
];
const ADDRESS_BOOK_METHODS: readonly (keyof AsyncMethods<AddressBookSteps> & string)[] = [
  'getAddressBooks', 'getAllAddressBooks', 'createAddressBook', 'updateAddressBook',
  'setDefaultAddressBook', 'deleteAddressBook', 'getContacts', 'getAllContacts',
  'getContact', 'createContact', 'updateContact', 'deleteContact', 'searchContacts',
];
const IMIP_METHODS: readonly (keyof AsyncMethods<ImipSteps> & string)[] = [
  'sendImipReply', 'sendImipInvitation', 'sendImipCancellation',
];
const CALENDAR_METHODS: readonly (keyof AsyncMethods<CalendarSteps> & string)[] = [
  'getCalendarEventNotifications', 'destroyCalendarEventNotifications',
  'getParticipantIdentities', 'setDefaultParticipantIdentity',
  'getCalendars', 'getAllCalendars', 'getAllCalendarsWithFailures',
  'createCalendar', 'updateCalendar', 'setDefaultCalendar', 'deleteCalendar',
  'getCalendarEvents', 'getCalendarEventKeywords', 'supportsSyntheticCalendarIds',
  'queryAllCalendarEvents', 'queryCalendarEvents', 'getCalendarEvent',
  'createCalendarEvent', 'batchCreateCalendarEvents', 'updateCalendarEvent',
  'parseCalendarEvents', 'deleteCalendarEvent', 'batchDeleteCalendarEvents',
  'getCalendarTasks', 'getCalendarTask', 'createCalendarTask', 'updateCalendarTask',
  'deleteCalendarTask',
];
const PRINCIPAL_METHODS: readonly (keyof AsyncMethods<PrincipalSteps> & string)[] = [
  'listPrincipals', 'getPrincipals', 'mayGetAvailability', 'getPrincipalTypes',
  'getAccountOwners', 'getPrincipalAvailability', 'getPrincipalsAvailability',
  'findPrincipalByEmail',
];
const SHARE_METHODS: readonly (keyof AsyncMethods<ShareSteps> & string)[] = [
  'getShareNotifications', 'destroyShareNotifications', 'setCalendarShare',
  'setAddressBookShare', 'getMailboxShareWith', 'setMailboxShare',
  'setMailboxShareWith', 'getShareTargets', 'applyShareChanges',
];
const TEAM_NOTE_METHODS: readonly (keyof AsyncMethods<TeamNoteSteps> & string)[] = [
  'queryTeamNotes', 'getTeamNotes', 'createTeamNote', 'destroyTeamNote', 'createTeamNotesFolder',
];
const FILE_METHODS: readonly (keyof AsyncMethods<FileSteps> & string)[] = [
  'getFileNodes', 'listFileNodes', 'listAllFileNodes',
  'listAllFileNodesAcrossAccounts', 'listAllFileNodesWithCoverage',
  'setFileNodeShare', 'createFileDirectory', 'copyBlobs', 'createFileNode',
  'updateFileNode', 'replaceFileNodeBlob', 'updateFileNodes', 'destroyFileNodes',
  'copyFileNode',
];
const ARCHIVED_METHODS: readonly (keyof AsyncMethods<ArchivedItemSteps> & string)[] = [
  'queryArchivedItemIds', 'listArchivedEmails', 'hasArchivedEmail', 'restoreArchivedItems',
];

const SIEVE_METHODS = [
  'getSieveScripts', 'getSieveScriptContent', 'createSieveScript',
  'updateSieveScript', 'deleteSieveScript', 'activateSieveScript',
  'deactivateSieveScript', 'validateSieveScript',
] as const;
const PUSH_SUBSCRIPTION_METHODS = [
  'listPushSubscriptions', 'createPushSubscription', 'verifyPushSubscription',
  'updatePushSubscription', 'destroyPushSubscription',
] as const;

// Public to other steps on the host, internal to the flat API.
const internalSteps = [
  'getSubmissionAccountId',
  'refetchTruncatedBodyValues',
] as const;

type Calls = Omit<typeof sieve, 'getSieveCapabilities'> & typeof pushSubscriptions;
type TransportMethods = {
  [K in keyof Calls as Calls[K] extends (...args: never[]) => unknown ? K : never]:
    Calls[K] extends (transport: never, ...args: infer A) => infer T ? (...args: A) => T : never;
};
type LazyDomainMethods = AsyncDomainMethods<LazyDomainInstances[keyof LazyDomainInstances], 'setShareWith' | 'fileImmediateSend'>;

// The static block installs the methods described by the interface on this
// exact prototype. client-contract.test.ts checks every method at runtime.
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- methods installed from the same registry
export interface JMAPClient extends DomainMethods<typeof domains, typeof internalSteps[number]>, LazyDomainMethods, TransportMethods {}
// eslint-disable-next-line no-redeclare, @typescript-eslint/no-unsafe-declaration-merging -- typed prototype installation
export class JMAPClient extends JmapCore {
  static {
    installDomains(this.prototype, domains, client => client.domains, internalSteps);
    installLazyDomain(this.prototype, SUBMISSION_METHODS, client => client.lazyDomain('submission'));
    installLazyDomain(this.prototype, ADDRESS_BOOK_METHODS, client => client.lazyDomain('addressBooks'));
    installLazyDomain(this.prototype, IMIP_METHODS, client => client.lazyDomain('imipSteps'));
    installLazyDomain(this.prototype, CALENDAR_METHODS, client => client.lazyDomain('calendars'));
    installLazyDomain(this.prototype, PRINCIPAL_METHODS, client => client.lazyDomain('principalSteps'));
    installLazyDomain(this.prototype, SHARE_METHODS, client => client.lazyDomain('shares'));
    installLazyDomain(this.prototype, TEAM_NOTE_METHODS, client => client.lazyDomain('teamNotes'));
    installLazyDomain(this.prototype, FILE_METHODS, client => client.lazyDomain('files'));
    installLazyDomain(this.prototype, ARCHIVED_METHODS, client => client.lazyDomain('archived'));
    installLazyTransportCalls(this.prototype, SIEVE_METHODS, () => import('./core/sieve'), client => client.transport);
    installLazyTransportCalls(this.prototype, PUSH_SUBSCRIPTION_METHODS, () => import('./core/push-subscriptions'), client => client.transport);
  }

  constructor(serverUrl: string, username: string, password: string) {
    super(serverUrl, username, password, bulwarkHooks());
  }

  private _learnedMaxDelayedSend: number | null = null;
  private readonly _contactBlobMediaRejected = new Set<string>();
  private readonly _lazyDomains = new Map<keyof LazyDomainInstances, Promise<LazyDomainInstances[keyof LazyDomainInstances]>>();

  /** What the domain modules read from this client; see ClientHost. */
  private readonly host: ClientHost = this.hostFor();
  private readonly domains = createDomains(domains, this.host);

  private lazyDomain<K extends keyof LazyDomainInstances>(key: K): Promise<LazyDomainInstances[K]> {
    let pending = this._lazyDomains.get(key) as Promise<LazyDomainInstances[K]> | undefined;
    if (!pending) {
      const load = lazyLoaders[key] as () => Promise<new (host: ClientHost) => LazyDomainInstances[K]>;
      pending = load().then((Steps) => new Steps(this.host));
      this._lazyDomains.set(key, pending);
    }
    return pending;
  }

  private hostFor(): ClientHost {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the getters read live state
    const client = this;
    return {
      transport: this.transport,
      backgroundTransport: this.backgroundTransport,
      get serverUrl() { return client.serverUrl; },
      get accountId() { return client.accountId; },
      get username() { return client.username; },
      get session() { return client.session; },
      get accounts() { return client.accounts; },
      get offlineOnly() { return client.offlineOnly; },
      get capabilities() { return client.capabilities; },
      get learnedMaxDelayedSend() { return client._learnedMaxDelayedSend; },
      set learnedMaxDelayedSend(limit: number | null) { client._learnedMaxDelayedSend = limit; },
      contactBlobMediaRejected: this._contactBlobMediaRejected,
      api: this,
      refetchTruncatedBodyValues: (emails, accountId) => this.domains.lists.refetchTruncatedBodyValues(emails, accountId),
      capableAccountIds: (capability, primaryId) => this.capableAccountIds(capability, primaryId),
      usingWithOwner: (capability) => this.usingWithOwner(capability),
      setDefaultIn: (method, accountId, id, using, failure) => this.setDefaultIn(method, accountId, id, using, failure),
      calendarUsing: () => this.usingWithOwner(CALENDARS_CAPABILITY),
      fileUsing: () => fileUsingForClient((cap) => this.hasCapability(cap), (cap) => this.usingWithOwner(cap)),
      setShareWith: (method, accountId, id, principalId, rights, using, failure) =>
        this.lazyDomain('shares').then((shares) => shares.setShareWith(method, accountId, id, principalId, rights, using, failure)),
      hideFolders: (accountId, ids) => this.domains.mailboxes.hiddenFolders.add(accountId, ids),
      fileImmediateSend: (submissionId, emailId, accountId, submissionAccountId) =>
        this.lazyDomain('submission').then((steps) => steps.fileImmediateSend(submissionId, emailId, accountId, submissionAccountId)),
    };
  }

  getClientKind(): ClientKind {
    return 'server';
  }

  hasClientFeature(_feature: ClientFeature): boolean {
    return true;
  }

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

  async getQuota(): Promise<StorageQuota | null> {
    if (!this.supportsQuota()) return null;
    try {
      const quotas = await quota.getQuotas(this.backgroundTransport, this.accountId, { onError: 'empty', empty: null });
      return quotas ? toStorageQuota(quotas.list || []) : null;
    } catch {
      return null;
    }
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

  async downloadBlob(blobId: string, name?: string, type?: string, accountId?: string, options?: { kind?: DownloadKind } & BlobFetchOptions): Promise<void> {
    // The device policy of this client's account (lib/device-policy.ts) may forbid it.
    const kind = options?.kind ?? 'attachment';
    if (!downloadAllowed(kind, { client: this })) return;
    const blob = await this.fetchBlob(blobId, name, type, accountId, { onProgress: options?.onProgress, signal: options?.signal });
    saveBlobAs(blob, name || 'download', { kind, subject: { client: this }, revokeAfterMs: 0 });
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
