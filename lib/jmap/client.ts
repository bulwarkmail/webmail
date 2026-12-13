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
import { createDomains, defineMethod, installDomains, type DomainMethods } from "./client-domains";
import type { JmapTransport } from "./core/transport";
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

const domains = {
  submission: SubmissionSteps,
  lists: MailListSteps,
  addressBooks: AddressBookSteps,
  search: MailSearchSteps,
  mailboxes: MailboxSteps,
  keywords: KeywordSteps,
  writes: MessageWriteSteps,
  identitySteps: IdentitySteps,
  imipSteps: ImipSteps,
  calendars: CalendarSteps,
  principalSteps: PrincipalSteps,
  metadata: MetadataSteps,
  shares: ShareSteps,
  teamNotes: TeamNoteSteps,
  files: FileSteps,
  archived: ArchivedItemSteps,
};

// Public to other steps on the host, internal to the flat API.
const internalSteps = [
  'throwIfHoldTooLong',
  'getSubmissionAccountId',
  'refetchTruncatedBodyValues',
  'calendarUsing',
  'setShareWith',
  'fileUsing',
  'isLegacyFileNodeServer',
  'getFilesCapableAccountIds',
] as const;

// These two modules export functions that take a transport as their first argument.
const transportCalls = { ...sieve, ...pushSubscriptions };
type Calls = typeof transportCalls;
type TransportMethods = {
  [K in keyof Calls as Calls[K] extends (...args: never[]) => unknown ? K : never]:
    Calls[K] extends (transport: JmapTransport, ...args: infer A) => infer T ? (...args: A) => T : never;
};

// The static block installs the methods described by the interface on this
// exact prototype. client-contract.test.ts checks every method at runtime.
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- methods installed from the same registry
export interface JMAPClient extends DomainMethods<typeof domains, typeof internalSteps[number]>, TransportMethods {}
// eslint-disable-next-line no-redeclare, @typescript-eslint/no-unsafe-declaration-merging -- typed prototype installation
export class JMAPClient extends JmapCore {
  static {
    installDomains(this.prototype, domains, client => client.domains, internalSteps);
    for (const [name, method] of Object.entries(transportCalls)) {
      if (typeof method !== 'function') continue;
      defineMethod(this.prototype, name, function (...args) {
        return Reflect.apply(method, undefined, [this.transport, ...args]);
      });
    }
  }

  constructor(serverUrl: string, username: string, password: string) {
    super(serverUrl, username, password, bulwarkHooks());
  }

  /** What the domain modules read from this client; see ClientHost. */
  private readonly host: ClientHost = this.hostFor();
  private readonly domains = createDomains(domains, this.host);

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
      refetchTruncatedBodyValues: (emails, accountId) => this.domains.lists.refetchTruncatedBodyValues(emails, accountId),
      capableAccountIds: (capability, primaryId) => this.capableAccountIds(capability, primaryId),
      usingWithOwner: (capability) => this.usingWithOwner(capability),
      setDefaultIn: (method, accountId, id, using, failure) => this.setDefaultIn(method, accountId, id, using, failure),
      calendarUsing: () => this.domains.calendars.calendarUsing(),
      fileUsing: () => this.domains.files.fileUsing(),
      isLegacyFileNodeServer: (accountId) => this.domains.files.isLegacyFileNodeServer(accountId),
      setShareWith: (method, accountId, id, principalId, rights, using, failure) => this.domains.shares.setShareWith(method, accountId, id, principalId, rights, using, failure),
      hideFolders: (accountId, ids) => this.domains.mailboxes.hiddenFolders.add(accountId, ids),
    };
  }

  getClientKind(): ClientKind {
    return 'server';
  }

  hasClientFeature(_feature: ClientFeature): boolean {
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
      const quotas = await quota.getQuotas(this.transport, this.accountId, { onError: 'empty', empty: null });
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

  async downloadBlob(blobId: string, name?: string, type?: string, accountId?: string, options?: { kind?: DownloadKind }): Promise<void> {
    // The device policy of this client's account (lib/device-policy.ts) may forbid it.
    const kind = options?.kind ?? 'attachment';
    if (!downloadAllowed(kind, { client: this })) return;
    const blob = await this.fetchBlob(blobId, name, type, accountId);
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
