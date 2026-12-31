import type { ClientFeature, ClientKind, IJMAPClient, UploadedEmailImport, UploadedEmailImportResult } from '@/lib/jmap/client-interface';
import type { BlobBatch } from '@/lib/jmap/core/blobs';
import type { FileNameRules } from '@/lib/file-name-rules';
import type { JmapResponse } from '@/lib/jmap/core/protocol';
import type { AccountInfo, Attachment, Email, Mailbox, Principal, ShareNotification, CalendarEventNotification, CalendarParticipantIdentity, CollectionChanges } from '@/lib/jmap/types';
import type { StateChange } from '@/lib/jmap/core/protocol';
import { getDemoData, type DemoData, type DemoProfile } from './demo-data';
import { generateDemoId } from './demo-utils';
import { ALICE, BOB, SARAH, PRIYA, LISA, SUPPORT } from './fixtures/people';
import { SUPPORT_ACCOUNT_ID } from './fixtures/mailboxes';
import { parseAuthenticationResults, parseSpamLLM, parseSpamScore } from '@/lib/email-headers';
import type { StorageQuota } from "@/lib/quota";
import { withEmlBlob } from './demo-eml';
import { createDomains, installDomains, type DomainMethods } from '@/lib/jmap/client-domains';
import { DemoShares } from './demo-shares';
import { DemoArchivedItems } from './demo-archived-items';
import { DemoMetadata } from './demo-metadata';
import { DemoTeamNotes } from './demo-team-notes';
import { DemoMailboxes } from './demo-mailboxes';
import { DemoMailLists } from './demo-mail-lists';
import { DemoMailWrites } from './demo-mail-writes';
import { DemoSubmission } from './demo-submission';
import { DemoBlobs } from './demo-blobs';
import { DemoIdentities } from './demo-identities';
import { DemoAddressBooks } from './demo-address-books';
import { DemoCalendars } from './demo-calendars';
import { DemoSieve } from './demo-sieve';
import { DemoFiles } from './demo-files';
import { askerOf, markReadFrom } from '@/lib/jmap/core/origin';

/** localStorage key that switches the simulated incoming mail off (screenshot runs). */
export const DEMO_SIMULATE_KEY = 'bulwark-demo-simulate';

const domains = {
  shares: DemoShares,
  archivedItems: DemoArchivedItems,
  metadata: DemoMetadata,
  teamNotes: DemoTeamNotes,
  mailboxes: DemoMailboxes,
  mailLists: DemoMailLists,
  mailWrites: DemoMailWrites,
  submission: DemoSubmission,
  blobs: DemoBlobs,
  identities: DemoIdentities,
  addressBooks: DemoAddressBooks,
  calendars: DemoCalendars,
  sieve: DemoSieve,
  files: DemoFiles,
};

/** Which argument of each way to read messages names the account; null: always the login's own. */
const READS = {
  getEmails: 1, getSomeEmails: 1, getEmail: 1, getThreadEmails: 1, searchEmails: 2, advancedSearchEmails: 1,
  getEmailsInMailbox: null, getScheduledEmails: null,
} as const;

/** Every message says where it was read from, as the JMAP client's do (lib/jmap/core/origin.ts). */
function markWhatIsRead(proto: object): void {
  const methods = proto as Record<string, (...args: unknown[]) => Promise<unknown>>;
  for (const [name, at] of Object.entries(READS)) {
    const read = methods[name];
    methods[name] = async function (this: IJMAPClient, ...args: unknown[]) {
      const asker = askerOf(this);
      const answer = await read.apply(this, args);
      const emails = Array.isArray(answer) ? answer : (answer as { emails?: unknown[] } | null)?.emails ?? [answer];
      markReadFrom(asker, at === null ? undefined : args[at] as string | undefined, emails);
      return answer;
    };
  }
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- the static block installs the same registry at runtime
export interface DemoJMAPClient extends DomainMethods<typeof domains> {}

/**
 * In-memory JMAP client for demo mode.
 * All data lives in memory - no server calls, no cookies. Only the demo
 * images under public/demo are fetched, from the app's own origin.
 *
 * One instance per demo login: `new DemoJMAPClient('work')` is the primary
 * account (with the shared Support mailbox delegated to it), and
 * `new DemoJMAPClient('personal')` the second account, with mail and contacts.
 */
// eslint-disable-next-line no-redeclare, @typescript-eslint/no-unsafe-declaration-merging -- typed prototype installation
export class DemoJMAPClient implements IJMAPClient {
  static {
    installDomains(this.prototype, domains, client => client.domains);
    markWhatIsRead(this.prototype);
  }

  private readonly domains;
  private readonly data: DemoData;
  private readonly profile: DemoProfile;
  private stateChangeCallback: ((change: StateChange) => void) | null = null;
  private incomingTimer: ReturnType<typeof setInterval> | null = null;

  constructor(profile: DemoProfile = 'work') {
    this.profile = profile;
    this.data = getDemoData(profile);
    this.domains = createDomains(domains, {
      api: this,
      data: this.data,
      profile,
      blobStore: new Map<string, Blob>(),
      recalcMailboxCounts: () => this.recalcMailboxCounts(),
      deriveHeaderFields: (email: Email) => this.deriveHeaderFields(email),
      emit: (change: StateChange) => this.stateChangeCallback?.(change),
    });
    // Fixtures carry raw headers the way a server sends them; derive the
    // parsed fields the viewer reads.
    for (const email of this.data.emails) {
      this.deriveHeaderFields(email);
      withEmlBlob(email);
    }
    this.recalcMailboxCounts();
  }

  private deriveHeaderFields(email: Email): void {
    const headers = email.headers;
    if (!headers) return;
    const header = (name: string) => {
      const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
      return key ? headers[key] : undefined;
    };
    const auth = header('authentication-results');
    if (auth && !email.authenticationResults) email.authenticationResults = parseAuthenticationResults(auth);
    // The fixtures are the mail the demo server received: their results stand
    // as written on receipt, which their unordered headers cannot show.
    if (auth && email.authenticationResultsOnReceipt === undefined) email.authenticationResultsOnReceipt = true;
    const spam = header('x-spam-score') ?? header('x-spam-status');
    if (typeof spam === 'string' && email.spamScore === undefined) {
      const parsed = parseSpamScore(spam);
      if (parsed) { email.spamScore = parsed.score; email.spamStatus = parsed.status; }
    }
    const llm = header('x-spam-llm');
    if (typeof llm === 'string' && !email.spamLLM) {
      const parsed = parseSpamLLM(llm);
      if (parsed) email.spamLLM = parsed;
    }
  }

  // ── Connection lifecycle ──────────────────────────────────────

  async connect(): Promise<void> {
    // Simulated incoming mail, unless a screenshot run switched it off.
    let simulate = true;
    try { simulate = typeof localStorage === 'undefined' || localStorage.getItem(DEMO_SIMULATE_KEY) !== 'off'; } catch { /* storage blocked */ }
    if (simulate) this.startIncomingEmailTimer();
  }

  disconnect(): void {
    this.stopIncomingEmailTimer();
    this.stateChangeCallback = null;
  }

  async reconnect(): Promise<void> { /* no-op */ }
  async ping(): Promise<void> { /* no-op */ }

  // ── Session / auth accessors ──────────────────────────────────

  getServerUrl(): string { return 'https://demo.example.com'; }
  getAuthHeader(): string { return 'Bearer demo-token'; }
  updateAccessToken(): void { /* no-op */ }
  upgradeToBearer(): void { /* no-op */ }
  updateBasicAuth(): void { /* no-op */ }
  getAccountId(): string { return this.data.accountId; }
  getUsername(): string { return this.data.username; }
  getTypedUsername(): string { return ''; }

  // ── Capabilities ──────────────────────────────────────────────

  /** The personal login has mail and contacts; everything else lives in the work account. */
  private get isPersonal(): boolean { return this.profile === 'personal'; }

  hasAccountCapability(capability: string, _accountId?: string): boolean {
    return capability === 'urn:ietf:params:jmap:submission';
  }

  getAccountInfo(accountId: string): AccountInfo | null {
    if (accountId !== this.getAccountId()) {
      // The Support group's account, named by its address as Stalwart names group accounts.
      if (accountId !== SUPPORT_ACCOUNT_ID || this.isPersonal) return null;
      return { name: SUPPORT.email, isPersonal: false, isReadOnly: false, accountCapabilities: {} };
    }
    return {
      name: this.getUsername(),
      isPersonal: true,
      isReadOnly: false,
      accountCapabilities: { 'urn:ietf:params:jmap:submission': {} },
    };
  }

  getCapabilities(): Record<string, unknown> {
    return {
      'urn:ietf:params:jmap:core': { maxSizeUpload: 50_000_000, maxCallsInRequest: 16, maxObjectsInGet: 500, maxObjectsInSet: 500 },
      'urn:ietf:params:jmap:mail': {},
      'urn:ietf:params:jmap:submission': { maxDelayedSend: 30 * 24 * 60 * 60, submissionExtensions: { FUTURERELEASE: true } },
      'urn:ietf:params:jmap:vacationresponse': {},
      'urn:ietf:params:jmap:quota': {},
      'urn:ietf:params:jmap:contacts': {},
      ...(this.isPersonal ? {} : {
        'urn:ietf:params:jmap:calendars': {},
        'urn:ietf:params:jmap:sieve': {},
        'urn:ietf:params:jmap:files': {},
        'urn:ietf:params:jmap:principals': {},
        'urn:ietf:params:jmap:principals:availability': {},
        'urn:ietf:params:jmap:mail:share': {},
      }),
    };
  }

  getMaxSizeUpload(): number { return 50_000_000; }
  getMaxCallsInRequest(): number { return 16; }
  getMaxObjectsInGet(): number { return 500; }
  getMaxObjectsInSet(): number { return 500; }
  getMaxDelayedSend(): number { return 30 * 24 * 60 * 60; }
  hidesMaxDelayedSend(): boolean { return false; }
  async findMaxDelayedSend(): Promise<number> { return this.getMaxDelayedSend(); }
  hasDelayedSend(): boolean { return true; }
  hasScheduledMailbox(): boolean { return true; }
  getEventSourceUrl(): string | null { return null; }
  supportsEmailSubmission(): boolean { return true; }
  supportsQuota(): boolean { return true; }
  supportsVacationResponse(): boolean { return true; }
  accountSupports(): boolean { return true; }
  supportsContacts(): boolean { return true; }
  supportsCalendars(): boolean { return !this.isPersonal; }
  supportsSieve(): boolean { return !this.isPersonal; }
  supportsFiles(): boolean { return !this.isPersonal; }

  // ── What the demo server doesn't have ─────────────────────────
  // Each answers the way a caller reads a server without the feature: no
  // limit, no extension, no session to keep, nothing to report.

  hasCapability(capability: string): boolean { return capability in this.getCapabilities(); }
  getClientKind(): ClientKind { return 'demo'; }
  // No deltas, no list-row attachment chips, no message files to open.
  hasClientFeature(_feature: ClientFeature): boolean { return false; }
  isPushStreamLive(): boolean { return false; }
  getKnownState(): string | undefined { return undefined; }
  async getEmailChanges(): Promise<CollectionChanges | null> { return null; }
  async getEmailAttachments(): Promise<Map<string, Attachment[]>> { return new Map(); }
  async parseEmailBlob(): Promise<Email | null> { return null; }
  // No session behind the demo: nothing to keep for offline mode, nothing to send.
  getBasicPassword(): string | null { return null; }
  isOfflineOnly(): boolean { return false; }
  getSessionSnapshot(): unknown { return null; }
  async requestNetworkOnly(): Promise<JmapResponse> { throw new Error('The demo has no server to ask'); }
  submissionAccountFor(): string { return this.getAccountId(); }
  keywordSortInverted(): boolean | null { return null; }
  getAccountCapability(): unknown { return undefined; }
  keepsServerTextOrder(): boolean { return false; }
  getFileNameRules(): FileNameRules | null { return null; }
  getMaxFileNodeDepth(): number | null { return null; }
  getMaxSizeAttachmentsPerEmail(): number { return 0; }
  getMaxParticipantsPerEvent(): number | null { return null; }
  getMaxConcurrentRequests(): number { return 4; }
  getSessionUsername(): string { return this.getUsername(); }
  async supportsSyntheticCalendarIds(): Promise<boolean> { return false; }
  answeredFromDevice(): boolean { return false; }
  onCredentialsRefused(): void {}
  replaceAuthHeader(): void {}
  isPasswordRefused(): boolean { return false; }
  refusePassword(): void {}
  goOnAfterRefusal(): void {}
  onAccessRefused(): void {}
  isAccessRefused(): boolean { return false; }
  supportsSubmissionExtension(): boolean { return false; }
  supportsContactBlobMedia(): boolean { return false; }
  rejectContactBlobMedia(): void {}
  supportsCalendarBlobLinks(): boolean { return false; }
  supportsShareNotifications(): boolean { return false; }
  async getShareNotifications(): Promise<ShareNotification[]> { return []; }
  async destroyShareNotifications(): Promise<void> {}
  sharesSeenWithKeywords(): boolean { return false; }
  advertisesPrivateBulwarkMetadata(): boolean { return false; }
  async updateBulwarkMetadata(): Promise<{ newState?: string }> { throw new Error('This server keeps no metadata for Bulwark'); }
  async getCalendarEventNotifications(): Promise<CalendarEventNotification[]> { return []; }
  async destroyCalendarEventNotifications(): Promise<void> {}
  async getParticipantIdentities(): Promise<CalendarParticipantIdentity[]> { return []; }
  async setDefaultParticipantIdentity(): Promise<void> {}
  async getAccountOwners(): Promise<Record<string, Principal>> { return {}; }
  async getDraftThreads(): Promise<Record<string, string> | undefined> { return undefined; }
  async getAllMailboxesWithState(_options?: { includeQuota?: boolean }): Promise<{ mailboxes: Mailbox[]; states: Record<string, string>; quota?: StorageQuota | null }> {
    return { mailboxes: await this.getAllMailboxes(), states: {} };
  }
  async getMailboxesByIds(ids: string[], accountId?: string): Promise<Mailbox[]> {
    return (await this.getMailboxes(accountId)).filter((mailbox) => ids.includes(mailbox.originalId ?? mailbox.id));
  }
  async getMailboxChanges(): Promise<CollectionChanges | null> { return null; }
  async setMailboxShareWith(): Promise<void> { throw new Error('Failed to update folder share'); }
  async getBlobsAsBase64(): Promise<BlobBatch | null> { return null; }
  async fetchBlobForTransfer(blobId: string): Promise<Uint8Array> {
    return new Uint8Array(await (await this.fetchBlob(blobId)).arrayBuffer());
  }
  // A client without batch import can't take uploaded blobs either.
  async importUploadedEmails(entries: UploadedEmailImport[]): Promise<UploadedEmailImportResult[]> {
    return entries.map(() => ({ error: "Import isn't available here" }));
  }

  // ── Push / state ──────────────────────────────────────────────

  setupPushNotifications(): boolean { return true; }
  closePushNotifications(): void { /* no-op in demo */ }
  // Demo changes arrive through the state-change callback, not a live stream.
  hasSSEStream(): boolean { return false; }
  onConnectionChange(): void { /* no-op in demo */ }
  onRateLimit(): void { /* no-op in demo */ }
  isRateLimited(): boolean { return false; }
  getRateLimitRemainingMs(): number { return 0; }
  onStateChange(callback: (change: StateChange) => void): void { this.stateChangeCallback = callback; }

  // PushSubscription endpoints have no meaning in demo mode - the demo client
  // never makes real network calls so there's nothing for the relay to push to.
  async listPushSubscriptions() { return []; }
  async createPushSubscription(): Promise<string> {
    throw new Error('Push subscriptions are not available in demo mode');
  }
  async verifyPushSubscription(): Promise<void> {
    throw new Error('Push subscriptions are not available in demo mode');
  }
  async updatePushSubscription(): Promise<void> {
    throw new Error('Push subscriptions are not available in demo mode');
  }
  async destroyPushSubscription(): Promise<void> { /* no-op */ }

  // ── Quota ─────────────────────────────────────────────────────

  async getQuota(): Promise<StorageQuota | null> {
    return { ...this.data.quota };
  }

  // ── Internal helpers ──────────────────────────────────────────

  private recalcMailboxCounts(): void {
    const shared = Object.values(this.data.sharedMailboxes).flatMap((s) => s.mailboxes);
    for (const mb of [...this.data.mailboxes, ...shared]) {
      const inMb = this.data.emails.filter(e => e.mailboxIds[mb.id]);
      mb.totalEmails = inMb.length;
      mb.unreadEmails = inMb.filter(e => !e.keywords.$seen).length;
      mb.totalThreads = new Set(inMb.map(e => e.threadId)).size;
      mb.unreadThreads = new Set(inMb.filter(e => !e.keywords.$seen).map(e => e.threadId)).size;
    }
  }

  private startIncomingEmailTimer(): void {
    this.stopIncomingEmailTimer();

    const scheduleNext = () => {
      const delay = 60_000 + Math.random() * 60_000; // 60-120 seconds
      this.incomingTimer = setTimeout(() => {
        this.simulateIncomingEmail();
        scheduleNext();
      }, delay);
    };
    scheduleNext();
  }

  private stopIncomingEmailTimer(): void {
    if (this.incomingTimer) {
      clearTimeout(this.incomingTimer);
      this.incomingTimer = null;
    }
  }

  private simulateIncomingEmail(): void {
    const inbox = this.data.mailboxes.find(m => m.role === 'inbox');
    if (!inbox || this.profile !== 'work') return;
    const senders = [ALICE, BOB, SARAH, PRIYA, LISA].map(p => ({ name: p.name, email: p.email }));
    const subjects = [
      'Quick question about the canary list',
      'Go/no-go moved by 15 minutes',
      'FYI: runbook comments addressed',
      'Can you look at #1291 before lunch?',
      'Lunch today?',
      'Reminder: changelog quote',
    ];

    const sender = senders[Math.floor(Math.random() * senders.length)];
    const subject = subjects[Math.floor(Math.random() * subjects.length)];
    const id = generateDemoId('email');

    const email: Email = {
      id, threadId: generateDemoId('thread'),
      mailboxIds: { [inbox.id]: true },
      keywords: {},
      size: 1800,
      receivedAt: new Date().toISOString(),
      from: [sender],
      to: [{ ...this.data.self }],
      subject, sentAt: new Date().toISOString(),
      preview: `Hi, ${subject.toLowerCase()}. Let me know what you think.`,
      hasAttachment: false,
      textBody: [{ partId: '1', blobId: generateDemoId('blob'), size: 120, type: 'text/plain' }],
      bodyValues: {
        '1': { value: `Hi,\n\n${subject}. Let me know what you think.\n\nBest,\n${sender.name}` },
      },
      messageId: `<${id}@demo.example.com>`,
    };

    this.data.emails.unshift(withEmlBlob(email));
    this.recalcMailboxCounts();

    // Notify state change to trigger UI refresh
    this.stateChangeCallback?.({
      '@type': 'StateChange',
      changed: { [this.data.accountId]: { Email: generateDemoId('state'), Mailbox: generateDemoId('state') } },
    });
  }
}
