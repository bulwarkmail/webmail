/**
 * Synchronous session capability and server-limit helpers for lazy JMAP domains.
 *
 * Kept tiny so checking capabilities or formatting limits never pulls the heavy
 * calendar, submission, files, contacts, shares, archive or sieve modules onto
 * the mail boot path. Async methods in those modules load on demand via
 * installLazyDomains in client-domains.ts.
 */
import type { FileNameRules } from "@/lib/file-name-rules";
import { fileNameRulesFrom } from "@/lib/file-name-rules";
import type { SieveCapabilities } from "./core/sieve";
import {
  FILENODE_CAPABILITY,
  MAIL_SHARE_CAPABILITY,
  PRINCIPALS_OWNER_CAPABILITY,
  SIEVE_CAPABILITY,
  SUBMISSION_CAPABILITY,
  usingCapabilities,
} from "./core/protocol";
import {
  STALWART_ADVERTISED_MAX_DELAYED_SEND,
  STALWART_DEFAULT_MAX_HOLD,
  type SubmissionCapability,
} from "./submission-limits";
import type { ClientHost } from "./client-host";

const STALWART_CAPABILITY = "urn:stalwart:jmap";
const PRINCIPALS_AVAILABILITY_CAPABILITY = "urn:ietf:params:jmap:principals:availability";

export function fileUsingForClient(hasCapability: (capability: string) => boolean, usingWithOwner: (capability: string) => string[]): string[] {
  if (hasCapability(FILENODE_CAPABILITY)) return usingWithOwner(FILENODE_CAPABILITY);
  return hasCapability(PRINCIPALS_OWNER_CAPABILITY) ? usingCapabilities(PRINCIPALS_OWNER_CAPABILITY) : usingCapabilities();
}

export class ClientCapabilitySteps {
  constructor(private readonly c: ClientHost) {}

  // ── Calendar ──

  /**
   * The most participants an event may have, from the account's calendars
   * capability (`maxParticipantsPerEvent`; the primary calendar account's
   * when the account names none), or null when it is not advertised.
   * Stalwart refuses to create or update an event with more ATTENDEEs, an
   * answer to an invitation included.
   */
  getMaxParticipantsPerEvent(accountId?: string): number | null {
    for (const id of [accountId, this.c.api.getCalendarsAccountId()]) {
      if (!id) continue;
      const capability = this.c.api.getAccountCapability("urn:ietf:params:jmap:calendars", id) as
        { maxParticipantsPerEvent?: unknown } | undefined;
      const max = capability?.maxParticipantsPerEvent;
      if (typeof max === 'number' && max > 0) return max;
    }
    return null;
  }

  /**
   * Whether CalendarEvent/set in the account keeps a link that carries a
   * blobId, which is how a file is attached to an event. Stalwart does and
   * lists CalendarEvent among the blob capability's supportedTypeNames.
   */
  supportsCalendarBlobLinks(accountId?: string): boolean {
    const id = accountId || this.c.api.getCalendarsAccountId();
    const blob = this.c.api.getAccountCapability("urn:ietf:params:jmap:blob", id) as { supportedTypeNames?: unknown } | undefined;
    return Array.isArray(blob?.supportedTypeNames) && blob.supportedTypeNames.includes("CalendarEvent");
  }

  // ── Submission ──

  getSubmissionAccountId(accountId?: string): string {
    const submissionPrimary = this.c.session?.primaryAccounts?.[SUBMISSION_CAPABILITY];
    if (accountId && this.c.session?.accounts?.[accountId]?.accountCapabilities?.[SUBMISSION_CAPABILITY]) {
      return accountId;
    }
    return submissionPrimary || accountId || this.c.accountId;
  }

  submissionAccountFor(accountId?: string): string {
    return this.getSubmissionAccountId(accountId);
  }

  #getSubmissionCapability(accountId?: string): SubmissionCapability | undefined {
    const submissionAccountId = this.getSubmissionAccountId(accountId);
    return this.c.session?.accounts?.[submissionAccountId]?.accountCapabilities?.[SUBMISSION_CAPABILITY] as SubmissionCapability | undefined;
  }

  #hasSubmissionExtension(submissionExtensions: unknown, extension: string): boolean {
    const target = extension.toUpperCase();
    if (Array.isArray(submissionExtensions)) {
      return submissionExtensions.some(item => typeof item === 'string' && item.toUpperCase() === target);
    }
    if (submissionExtensions && typeof submissionExtensions === 'object') {
      return Object.entries(submissionExtensions as Record<string, unknown>)
        .some(([key, value]) => key.toUpperCase() === target && value !== false && value != null);
    }
    return false;
  }

  getMaxDelayedSend(accountId?: string): number {
    const submissionAccountId = this.getSubmissionAccountId(accountId);
    const maxDelayedSend = this.#getSubmissionCapability(submissionAccountId)?.maxDelayedSend;
    if (typeof maxDelayedSend !== 'number' || maxDelayedSend <= 0) return 0;
    const learned = this.c.learnedMaxDelayedSend.get(submissionAccountId);
    if (this.hidesMaxDelayedSend(submissionAccountId)) return learned ?? STALWART_DEFAULT_MAX_HOLD;
    return learned === undefined ? maxDelayedSend : Math.min(maxDelayedSend, learned);
  }

  hidesMaxDelayedSend(accountId?: string): boolean {
    const submissionAccountId = this.getSubmissionAccountId(accountId);
    return this.#getSubmissionCapability(submissionAccountId)?.maxDelayedSend === STALWART_ADVERTISED_MAX_DELAYED_SEND
      && this.c.api.hasAccountCapability(STALWART_CAPABILITY, submissionAccountId);
  }

  hasDelayedSend(accountId?: string): boolean {
    const submissionCapability = this.#getSubmissionCapability(accountId);
    const hasFutureRelease = this.#hasSubmissionExtension(submissionCapability?.submissionExtensions, 'FUTURERELEASE');
    return !!submissionCapability && hasFutureRelease && this.getMaxDelayedSend(accountId) > 0;
  }

  /** Scheduled lists submissions from all accounts in this session. */
  hasScheduledMailbox(): boolean {
    if (this.hasDelayedSend()) return true;
    return Object.entries(this.c.session?.accounts ?? {}).some(([id, account]) =>
      !!account.accountCapabilities?.[SUBMISSION_CAPABILITY] && this.hasDelayedSend(id));
  }

  supportsSubmissionExtension(extension: string, accountId?: string): boolean {
    return this.#hasSubmissionExtension(this.#getSubmissionCapability(accountId)?.submissionExtensions, extension);
  }

  // ── Files ──

  #fileNodeLimits(accountId?: string): Record<string, unknown> | undefined {
    const own = this.c.api.getFilesAccountId();
    return (this.c.api.getAccountCapability(FILENODE_CAPABILITY, accountId || own) ??
      this.c.api.getAccountCapability(FILENODE_CAPABILITY, own)) as Record<string, unknown> | undefined;
  }

  getFileNameRules(accountId?: string): FileNameRules | null {
    return fileNameRulesFrom(this.#fileNodeLimits(accountId));
  }

  getMaxFileNodeDepth(accountId?: string): number | null {
    const depth = this.#fileNodeLimits(accountId)?.maxFileNodeDepth;
    return typeof depth === 'number' && depth > 0 ? depth : null;
  }

  // ── Address books ──

  supportsContactBlobMedia(accountId?: string): boolean {
    const id = accountId || this.c.api.getContactsAccountId();
    if (this.c.contactBlobMediaRejected.has(id)) return false;
    const blob = this.c.api.getAccountCapability("urn:ietf:params:jmap:blob", id) as { supportedTypeNames?: unknown } | undefined;
    return Array.isArray(blob?.supportedTypeNames) && blob.supportedTypeNames.includes("ContactCard");
  }

  rejectContactBlobMedia(accountId?: string): void {
    this.c.contactBlobMediaRejected.add(accountId || this.c.api.getContactsAccountId());
  }

  // ── Shares ──

  supportsShareNotifications(): boolean {
    return this.c.api.supportsPrincipals();
  }

  supportsMailboxSharing(accountId?: string): boolean {
    return this.c.api.hasAccountCapability(MAIL_SHARE_CAPABILITY, accountId || this.c.accountId);
  }

  /**
   * Whether the server keeps a folder's "mark as read" and keyword rights as
   * one right, so a read-only share can also flag mail. Stalwart does (a read
   * grant reads back with maySetKeywords); every Stalwart account lists
   * principals:owner (see keepsServerTextOrder).
   */
  sharesSeenWithKeywords(accountId?: string): boolean {
    return this.c.api.hasAccountCapability(PRINCIPALS_OWNER_CAPABILITY, accountId);
  }

  // ── Principals ──

  supportsAvailability(): boolean {
    return this.c.api.supportsPrincipals() && this.c.api.hasCapability(PRINCIPALS_AVAILABILITY_CAPABILITY);
  }

  // ── Archived items ──

  advertisesArchivedItems(accountId?: string): boolean {
    return this.c.api.hasAccountCapability(STALWART_CAPABILITY, accountId || this.c.accountId);
  }

  // ── Sieve ──

  getSieveCapabilities(accountId?: string): SieveCapabilities | null {
    const accountInfo = this.c.transport.account(accountId || this.c.transport.accountFor(SIEVE_CAPABILITY));
    if (!accountInfo?.accountCapabilities) return null;
    const caps = accountInfo.accountCapabilities[SIEVE_CAPABILITY];
    return (caps as SieveCapabilities) || null;
  }
}
