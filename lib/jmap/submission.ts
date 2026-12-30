/**
 * Sending mail in the Bulwark layer: drafts, sends, raw sends, scheduled
 * sends, read receipts and copying mail across accounts. The EmailSubmission
 * calls themselves are core's; around them sit the steps for Stalwart:
 * reading back the delivery status, learning the hold limit from a refused
 * schedule, and pruning submission records to stay under its quota.
 */
import { invoke, sendBatch, call, type Call } from "./core/batch";
import { isLocalBlobId } from '@/lib/store/outbox/items';
import { UNDO_HOLD_MARGIN_SECONDS, undoDelaySeconds } from '@/lib/outgoing/undo-delay';
import type { Email, Mailbox, Identity, EmailAddress, DeliveryStatus, EmailSubmission, RejectedRecipient, ScheduledEmail, SendEmailResult } from "./types";
import type { RawSubmissionOptions, UploadedEmailImport, UploadedEmailImportResult } from "./client-interface";
import { batched } from "./core/request-limits";
import { KEYWORD_DRAFT, KEYWORD_SEEN, keywordPointer } from "./patch-pointer";
import { debug } from "@/lib/debug";
import { sanitizeDisplayName, splitMailbox } from "@/lib/rfc5322-mailbox";
import { jmapError, jmapErrorType, jmapSetError, type JmapErrorInfo } from "./core/errors";
import { RescheduleDroppedError, RescheduleReadError, RescheduleRestoredError } from "./reschedule-error";
import { isStandInId } from "./stand-in-ids";
import type { ClientHost } from "./client-host";
import * as mail from "./core/mail";
import * as submissions from "./core/submission";
import { type JmapResponse } from "./core/protocol";
import { answerAt, answerFor, assertQuerySucceeded, methodErrorOf, resultOf } from "./core/calls";
import { IS_LITE } from "@/lib/lite";
import { emailMatchesLogin, signatureSender, sortIdentities } from "@/lib/identity-order";
import { getOfflineHooks } from "./offline-hooks";
import { isNetworkFailure } from "./core/interceptor";
import { SendNotStartedError } from "./offline-hooks";
import { messagePriorityHeaders, type MessagePriority } from "@/lib/message-priority";
import { customHeaderProperties, withLabelHeaders } from "@/lib/outgoing/custom-headers";
import { outgoingKeywordMap } from "@/lib/outgoing/outgoing-keywords";
import { draftLabelProperty } from "@/lib/classification/labels";
import { draftSignatureProperty } from "@/lib/compose/draft-signature";
import { attachmentParts, HTML_PART_ID, relatedBodyStructure, repointAttachments, TEXT_PART_ID, type OutgoingBodyPart, type SavedPart } from "./outgoing-body";
import { embedSignatureImages, hasMarkedSignatureImage, linkedForSigning, SIGNATURE_EMBED_CLASS, signatureImageLimits, signatureImageLinks, signatureLinksSent } from "@/lib/signature-inline-images";
import { inlineSignatureImages, SIGNATURE_IMAGE_SOURCE } from "@/lib/data-images";
import { addBodyMediaToAttachments } from "./body-media-attachments";
import { isThreadingMessageId, stripMessageIdBrackets } from "@/lib/email-threading";
import { type EnvelopeAddress, NoLongerScheduledError, RecipientsRejectedError, SUBMISSION_PRUNE_INTERVAL_MS, SUBMISSION_ROOM_RECHECK_MS, SUBMISSION_SCAN_MAX_PAGES, SendUnconfirmedError, SubmissionQuotaError, type SubmissionSendOptions, createDelayedSubmissionEnvelope, requestNeverRan, submissionFailure, deliveryStatusCall, generateMessageId, identityEmailIsSubAddressOf, identityEmailIsWildcardFor, identityEmailMatchesExactly, isSmimeEmail, normalizeEnvelopeRecipients, prunableSubmissionIds, readSubmissionDestroy, rejectedRecipients, rescheduledEnvelope, sendMethodErrors, submissionCreateError, submissionDestroyCall, submissionEnvelopeParameters, takeDeliveryStatus } from "./email-submission";
import { HOLD_BEYOND_ANY_LIMIT, ScheduleTooLateError, type SubmissionCapability, parseHoldLimit } from "./submission-limits";
import { mailboxIdsReplacement } from "./mailbox-wire";
import { utcDate } from '@/lib/utc-date';

/** A submission request's answer, or what its failure means for the send (submissionFailure). */
async function submitting(request: Promise<JmapResponse>): Promise<JmapResponse> {
  try {
    return await request;
  } catch (error) {
    throw submissionFailure(error);
  }
}

/** How long a reschedule waits before reading back a lost replacement a second time. */
export const REPLACEMENT_REREAD_MS = 5000;

/** A replacement submission whose answer was lost, and that the server shows no trace of. */
class ReplacementAbsentError extends Error {
  constructor() {
    super('The server has no replacement submission');
    this.name = 'ReplacementAbsentError';
  }
}

/**
 * A send held this long at most (the Undo window, "Send now") has its Sent
 * copy filed by the page that sent it once the message went (see
 * SubmissionSteps.#fileWhenReleased); a longer one is left to the prune. The
 * checks count from the release, each after the one before.
 */
const RELEASE_FILING_MAX_HOLD_MS = 15 * 60 * 1000;
const RELEASE_FILING_CHECKS_MS = [2_000, 10_000, 60_000];
/** Messages filed per request. */
const SENT_FILING_BATCH = 50;
// Count confirmed refusals on the original across tabs and restarts. Two
// retries after the first attempt, then release the submission quota slot.
const FILING_RETRIES = ['$bulwark-filing-retry-1', '$bulwark-filing-retry-2'];
/** A page that waits longer for another one's filing leaves it to the next prune: that one may be frozen. */
const SENT_FILING_WAIT_MS = 10_000;

/** Runs `file` while no other page of this browser files for the account. Rejects when the wait is too long. */
async function whileNoOtherPageFiles<T>(accountId: string, file: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks?.request) return file();
  return await locks.request(`bulwark-sent-filing:${accountId}`, { signal: AbortSignal.timeout(SENT_FILING_WAIT_MS) }, file);
}

/** A submission record as the prune reads it; `emailId` leads to its message. */
type SubmissionRecord = Pick<EmailSubmission, 'id' | 'sendAt' | 'undoStatus'> & Partial<Pick<EmailSubmission, 'emailId'>>;

/** A sent message or a copy of it, as #fileSentCopies compares them. */
type SentCopy = Pick<Email, 'id' | 'size'> & Partial<Pick<Email, 'mailboxIds' | 'keywords' | 'messageId'>>;
const SENT_COPY_PROPERTIES = ['id', 'size', 'mailboxIds', 'keywords', 'messageId'] as const;

// A Message-ID can belong to two independent sends. Only an import marked
// for this exact Stalwart email can replace it. Clear the mark after filing.
function filingKeyword(emailId: string): string {
  return `$bulwark-filing-${emailId}`;
}

function otherCopiesOf(email: SentCopy, mailboxIds: Record<string, boolean>, candidates: SentCopy[]): SentCopy[] {
  return candidates.filter((other) => other.id !== email.id && other.keywords?.[filingKeyword(email.id)]
    && other.messageId?.[0] === email.messageId?.[0] && !other.keywords[KEYWORD_DRAFT]
    && Object.keys(other.mailboxIds ?? {}).some((mailboxId) => mailboxIds[mailboxId]));
}

/**
 * The copy of a sent message that stays once it was imported again
 * (#fileSentCopies), out of the original and every import of it: this
 * page's, and any that another tab or device made at the same time. A copy the
 * server changed (encrypted) wins over the original, and of those the lowest
 * id, so that every page filing the message keeps the same one. Without one
 * the original stays, unless it is still a draft.
 */
function sentCopyToKeep(original: SentCopy, copies: SentCopy[]): string {
  const changed = copies.filter((copy) => copy.size !== original.size);
  const candidates = changed.length > 0 ? changed : original.keywords?.[KEYWORD_DRAFT] ? copies : [];
  return candidates.map((copy) => copy.id).sort()[0] ?? original.id;
}

export class SubmissionSteps {
  constructor(private readonly c: ClientHost) {}

  /** When each account's submission records were last pruned (epoch ms). */
  private submissionPrunedAt = new Map<string, number>();
  /**
   * Shared accounts that advertise EmailSubmission but refused this login's
   * calls with `forbidden` (Stalwart 0.16 did so for an account that only
   * shared an address book or a calendar). Left out of getSubmissionAccountIds for the session.
   */
  private refusedSubmissionAccounts = new Set<string>();
  /** Accounts where making room found nothing to free, until when (epoch ms). */
  private submissionRoomRecheckAt = new Map<string, number>();
  /** Identities per candidate account for resolveSendAccountId, briefly cached. */
  private sendIdentitiesCache: { key: string; identitiesByAccount: Array<[string, Identity[]]>; expires: number } | null = null;
  /** The blob ids of the draft versions saved here, by account and id. */
  private savedDrafts = new Map<string, string | undefined>();
  #draftKey(draftId: string, accountId: string | undefined): string {
    return JSON.stringify([accountId || this.c.accountId, draftId]);
  }
  /** The blob id of a draft version saved here, for whoever goes on with it. Read when the server's answer to the save had none. */
  async draftBlobIdOf(draftId: string, accountId?: string): Promise<string | undefined> {
    const key = this.#draftKey(draftId, accountId);
    if (this.savedDrafts.has(key) && !this.savedDrafts.get(key)) {
      const read = await invoke(this.c.transport,
        call("Email/get", { accountId: accountId || this.c.accountId, ids: [draftId], properties: ["id", "blobId"] }),
        { onError: 'empty', empty: undefined },
      ).catch(() => undefined);
      this.savedDrafts.set(key, (read?.list?.[0] as Pick<Email, 'blobId'> | undefined)?.blobId);
    }
    return this.savedDrafts.get(key);
  }
  /**
   * Whether `draftId` in that account is the draft whose blob id was `blobId`
   * when it was opened or saved. No when it can't be read, and when its account
   * or blob id isn't known: nothing stands in for either.
   *
   * A draft made on this device has a stand-in for both ids. Read by it, it
   * answers with the stand-in while it is only here, and with the server's id
   * once it is there: then it has to be a draft in that account.
   */
  async isDraftVersion(draftId: string, accountId: string | undefined, blobId: string | undefined): Promise<boolean> {
    if (!accountId || !draftId) return false;
    const standIn = isStandInId(draftId);
    const known = blobId && !isStandInId(blobId) ? blobId : undefined;
    if (!standIn && !known) return false;
    try {
      const response = await invoke(this.c.transport,
        call("Email/get", { accountId, ids: [draftId], properties: ["id", "blobId", "keywords"] }),
        { onError: 'empty', empty: undefined },
      );
      const email = response?.list?.[0] as Pick<Email, 'id' | 'blobId' | 'keywords'> | undefined;
      if (!email) return false;
      if (standIn && email.id === draftId) return true;
      return email.keywords?.[KEYWORD_DRAFT] === true && (!known || email.blobId === known);
    } catch (error) {
      debug.warn('email', 'Could not read the old version of a draft, it stays:', error);
      return false;
    }
  }
  /** Removes a draft version, only when it is that draft (isDraftVersion). False when it stays. */
  async removeDraftVersion(draftId: string, accountId: string | undefined, blobId: string | undefined): Promise<boolean> {
    if (!(await this.isDraftVersion(draftId, accountId, blobId))) return false;
    await this.c.api.deleteEmail(draftId, accountId);
    this.savedDrafts.delete(this.#draftKey(draftId, accountId));
    return true;
  }
  async createDraft(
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
    // `classification`: the composer's label choice (an id, null for none),
    // kept in X-Bulwark-Label so a re-opened draft restores it.
    options?: { priority?: MessagePriority; accountId?: string; previousDraftAccountId?: string; previousDraftBlobId?: string; classification?: string | null; keywords?: string[]; signatureAtEnd?: boolean; draftsMailboxId?: string },
  ): Promise<string> {
    // A draft for a group identity belongs in the group's Drafts, like its
    // Sent copy (#1090).
    const draftAccountId = options?.accountId ?? await this.resolveSendAccountId(fromEmail);
    let draftsMailbox: { id: string } | undefined =
      options?.draftsMailboxId && draftAccountId === this.c.accountId
        ? { id: options.draftsMailboxId }
        : undefined;
    if (!draftsMailbox) {
      const mailboxResponse = await invoke(this.c.transport,
        call("Mailbox/get", { accountId: draftAccountId }),
        { onError: 'empty', empty: undefined },
      );
      const mailboxes = (mailboxResponse?.list || []) as Mailbox[];
      draftsMailbox = mailboxes.find(mb => mb.role === 'drafts');
    }
    if (!draftsMailbox) {
      throw new Error('No drafts mailbox found');
    }

    attachments = await this.#withPartsOfFlushedDraft(attachments, draftId, options?.previousDraftAccountId);

    // Files attached offline go up now if the server answers. If it doesn't,
    // the draft stays on the device with them, as when offline.
    const hooks = getOfflineHooks();
    if (attachments?.some(att => isLocalBlobId(att.blobId)) && hooks?.resolveHeldAttachments && !this.c.offlineOnly && !hooks.skipNetwork(this.c.api)) {
      try {
        attachments = await hooks.resolveHeldAttachments(this.c.api, attachments, draftAccountId);
      } catch (error) {
        if (!(error instanceof Error) || error.name !== 'SendNotStartedError') throw error;
      }
    }

    const emailId = `draft-${Date.now()}`;

    interface EmailDraft {
      messageId: string[];
      from: { name?: string; email: string }[];
      to: { name?: string; email: string }[];
      cc?: { name?: string; email: string }[];
      bcc?: { name?: string; email: string }[];
      subject: string;
      keywords: Record<string, boolean>;
      mailboxIds: Record<string, boolean>;
      bodyValues: Record<string, { value: string }>;
      textBody?: { partId: string; type?: string }[];
      htmlBody?: { partId: string; type: string }[];
      attachments?: OutgoingBodyPart[];
      bodyStructure?: OutgoingBodyPart;
      inReplyTo?: string[];
      references?: string[];
      [header: `header:${string}`]: string;
    }

    const sanitizedFromName = sanitizeDisplayName(fromName);
    // A reply draft keeps its thread: re-opened or re-sent after Undo, it has
    // nothing else to rebuild In-Reply-To / References from. An id with white
    // space or a control character in it is dropped (isThreadingMessageId).
    const draftInReplyTo = inReplyTo?.map(stripMessageIdBrackets).filter(isThreadingMessageId);
    const draftReferences = references?.map(stripMessageIdBrackets).filter(isThreadingMessageId);
    const emailData: EmailDraft = {
      // Fixed here: when the connection breaks on the way, this is how the
      // device later finds out whether the server took the draft after all.
      messageId: [generateMessageId(splitMailbox(fromEmail || this.c.username).email)],
      from: [{ ...(sanitizedFromName ? { name: sanitizedFromName } : {}), email: fromEmail || this.c.username }],
      // "Name <addr>" must be split into the two JMAP fields: storing the whole
      // mailbox as the address makes the server treat the display name as part
      // of the addr-spec, and the draft goes out to `Name<addr` (#672).
      to: to.map((recipient) => splitMailbox(recipient)),
      cc: cc?.length ? cc.map((recipient) => splitMailbox(recipient)) : undefined,
      bcc: bcc?.length ? bcc.map((recipient) => splitMailbox(recipient)) : undefined,
      subject,
      keywords: { ...outgoingKeywordMap(options?.keywords), [KEYWORD_SEEN]: true, [KEYWORD_DRAFT]: true },
      mailboxIds: { [draftsMailbox.id]: true },
      bodyValues: htmlBody
        ? { "text": { value: body }, "html": { value: htmlBody } }
        : { "1": { value: body } },
      textBody: htmlBody
        ? [{ partId: "text", type: "text/plain" }]
        : [{ partId: "1" }],
      ...(htmlBody ? { htmlBody: [{ partId: "html", type: "text/html" }] } : {}),
      ...(draftInReplyTo?.length ? { inReplyTo: draftInReplyTo } : {}),
      ...(draftReferences?.length ? { references: draftReferences } : {}),
      // A re-opened draft reads its priority back from these (#970).
      ...messagePriorityHeaders(options?.priority),
      ...draftLabelProperty(options?.classification),
      // Whether a plain-text draft ends with the composer's signature (#2130).
      ...draftSignatureProperty(options?.signatureAtEnd),
    };

    // Images the HTML shows by cid: go into a multipart/related beside it
    // (#1451), so the draft and the mail sent from it display them.
    const putParts = (parts: typeof attachments) => {
      const draftStructure = relatedBodyStructure(htmlBody, parts);
      if (draftStructure) {
        delete emailData.textBody;
        delete emailData.htmlBody;
        emailData.bodyStructure = draftStructure;
      } else if (parts?.length) {
        emailData.attachments = attachmentParts(parts);
      }
    };
    putParts(attachments);

    // Destroy the previous draft version only AFTER the replacement was
    // created (#849). A combined `Email/set { create, destroy }` processes
    // the two independently: when the create references part blobs of the
    // previous version (re-opened draft with attachments) and fails with
    // blobNotFound, the destroy still went through - deleting the last good
    // copy of the draft. Worst case now is an orphaned old version.
    const createVersion = () => mail.sendEmailSet(this.c.transport, {
      accountId: draftAccountId,
      create: { [emailId]: emailData },
    });
    let response = await createVersion();
    // A part that died with the message it belonged to: its file is in the draft
    // under another id now. Once, with the parts the draft has.
    if (draftId && answerAt(response)?.[1]?.notCreated?.[emailId]?.type === 'blobNotFound') {
      const fresh = await this.#withPartsOfDraft(attachments, draftId, options?.previousDraftAccountId);
      if (fresh !== attachments) {
        attachments = fresh;
        putParts(fresh);
        response = await createVersion();
      }
    }

    const result = resultOf(answerAt(response), "Email/set");
    if (result) {

      // An empty notCreated map is a success some servers spell out.
      if (result.notCreated && Object.keys(result.notCreated).length) {
        const errors = result.notCreated;
        const firstError = Object.values(errors)[0] as { description?: string; type?: string };
        console.error('Draft save error:', firstError);
        throw new Error(firstError?.description || firstError?.type || 'Failed to save draft');
      }

      if (result.created?.[emailId]) {
        const newDraftId = result.created[emailId].id;
        this.savedDrafts.set(this.#draftKey(newDraftId, draftAccountId), result.created[emailId].blobId);

        // A version saved on the device replaces the old one when it reaches the
        // server, not before: the old one stays there until then. The device
        // is told which one it was.
        const onDevice = isStandInId(newDraftId);
        const oldAccountId = options?.previousDraftAccountId;
        const oldBlobId = options?.previousDraftBlobId;
        if (draftId && oldAccountId && (onDevice ? !!oldBlobId || isStandInId(draftId) : await this.isDraftVersion(draftId, oldAccountId, oldBlobId))) {
          try {
            const destroyResponse = await sendBatch(this.c.transport, [
              call("Email/set", { accountId: oldAccountId, destroy: [draftId], ...(onDevice ? { replacedBy: newDraftId, replacedBlobId: oldBlobId } : {}) }),
            ], undefined, onDevice ? { deviceOnly: true } : undefined);
            const destroyResult = answerAt(destroyResponse)?.[1];
            if (destroyResult?.notDestroyed) {
              console.warn('Failed to destroy old draft:', destroyResult.notDestroyed);
            }
            this.savedDrafts.delete(this.#draftKey(draftId, oldAccountId));
          } catch (err) {
            console.warn('Failed to destroy old draft:', err);
          }
        }

        return newDraftId;
      }
    }

    console.error('Unexpected draft save response:', response);
    throw new Error('Failed to save draft');
  }
  /** `attachments` pointed at the parts the draft has now. The same list when nothing changes. */
  async #withPartsOfDraft<T extends { blobId: string; name: string; size?: number }>(attachments: T[] | undefined, draftId: string, accountId: string | undefined): Promise<T[] | undefined> {
    if (!attachments?.some((attachment) => !isLocalBlobId(attachment.blobId))) return attachments;
    let email: Pick<Email, "attachments" | "textBody" | "htmlBody"> | undefined;
    try {
      const response = await invoke(this.c.transport,
        call("Email/get", {
          accountId: accountId || this.c.accountId, ids: [draftId], properties: ["attachments", "textBody", "htmlBody"]
        }),
        { onError: 'empty', empty: undefined },
      );
      email = response?.list?.[0];
    } catch (error) {
      debug.warn('email', 'Could not read the parts of the draft:', error);
    }
    if (!email) return attachments;
    const parts: SavedPart[] = addBodyMediaToAttachments(email).attachments ?? [];
    const fresh = repointAttachments(attachments, parts, (attachment) => isLocalBlobId(attachment.blobId));
    return fresh.some((attachment, i) => attachment !== attachments[i]) ? fresh : attachments;
  }
  /**
   * A stand-in that has reached the server: the draft was created anew there, so
   * parts the page got from an older version may be gone.
   */
  async #withPartsOfFlushedDraft<T extends { blobId: string; name: string; size?: number }>(attachments: T[] | undefined, draftId: string | undefined, accountId: string | undefined): Promise<T[] | undefined> {
    const offline = getOfflineHooks();
    if (!draftId || !isStandInId(draftId) || !offline?.resolveStandIns || this.c.offlineOnly || offline.skipNetwork(this.c.api)) return attachments;
    const resolved = await offline.resolveStandIns(this.c.api, [draftId]);
    return resolved[draftId] ? this.#withPartsOfDraft(attachments, draftId, accountId) : attachments;
  }
  async sendEmail(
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
    envelopeMailFrom?: string,
    // `draftAccountId`: the account `draftId` lives in when it is not this
    // one (see createDraft). `messageId` and `existingCopyId` come from the
    // offline outbox: a Message-ID fixed when the message was queued, and the
    // copy already on the server that only needs submitting (lib/store/outbox/dedupe.ts).
    options?: SubmissionSendOptions & { messageId?: string; existingCopyId?: string; partsRepointed?: boolean }
  ): Promise<SendEmailResult> {
    const targetAccountId = await this.#beforeSubmission(() => this.resolveSendAccountId(fromEmail));
    const holdForSeconds = delayedUntil
      ? await this.#validateDelayedUntil(delayedUntil, this.getSubmissionAccountId(targetAccountId))
      : undefined;
    if (!options?.partsRepointed && !options?.existingCopyId) {
      attachments = await this.#beforeSubmission(() => this.#withPartsOfFlushedDraft(attachments, draftId, options?.draftAccountId));
    }
    const emailId = `send-${Date.now()}`;
    let sentMailbox: { id: string } | undefined;
    let draftsMailbox: { id: string } | undefined;
    if (options?.resolvedMailboxes && options.resolvedMailboxes.accountId === targetAccountId) {
      sentMailbox = { id: options.resolvedMailboxes.sentId };
      draftsMailbox = { id: options.resolvedMailboxes.draftsId };
    } else {
      const mboxResp = await this.#beforeSubmission(() => invoke(this.c.transport,
        call("Mailbox/get", { accountId: targetAccountId, properties: ["id", "role"] }),
        { onError: 'empty', empty: undefined },
      ));
      const mailboxes = (mboxResp?.list || []) as Mailbox[];
      sentMailbox = mailboxes.find(mb => mb.role === 'sent');
      draftsMailbox = mailboxes.find(mb => mb.role === 'drafts');
    }
    if (!sentMailbox) {
      throw new Error('No sent mailbox found');
    }
    if (!draftsMailbox) {
      throw new Error('No drafts mailbox found');
    }

    const requestedMailFrom = envelopeMailFrom ? splitMailbox(envelopeMailFrom).email : undefined;
    let finalIdentityId = identityId;
    let identityReplyTo: EmailAddress[] | undefined;
    let identityEmail: string | undefined;
    let identityName: string | undefined;
    let identityList: Identity[] | undefined;
    {
      identityList = options?.resolvedIdentities && options.resolvedIdentities.accountId === targetAccountId
        ? options.resolvedIdentities.list
        : ((await this.#beforeSubmission(() => invoke(this.c.transport,
            call("Identity/get", { accountId: targetAccountId }),
            { onError: 'empty', empty: undefined },
          )))?.list as Identity[] | undefined);

      if (!finalIdentityId) {
        finalIdentityId = targetAccountId;
      }

      if (identityList) {
        // In the user's order, not the server's: Stalwart 1.0 lists a group's
        // identity before the member's own, and a send that names no sender
        // (a List-Unsubscribe mailto: from the unified view) would go out
        // from the group's address.
        const identities = sortIdentities(
          identityList,
          this.c.username,
        );
        if (identities.length > 0) {
          // A requested MAIL FROM that is itself one of the account's
          // identities is sent through that identity, so the server accepts
          // it as the envelope sender (#1009).
          const envelopeIdentities = requestedMailFrom
            ? identities.filter(id => id.email.toLowerCase() === requestedMailFrom.toLowerCase())
            : [];
          let matchingIdentity: Identity | undefined = (targetAccountId === this.c.accountId
            ? envelopeIdentities.find(id => id.id === identityId)
            : undefined) ?? envelopeIdentities[0];
          if (!matchingIdentity && identityId) {
            // Identity ids are per account, and the composer's come from the
            // user's own account. In a shared account the same id can be
            // another of its addresses, and the server derives MAIL FROM from
            // that identity (#1450): there the id only counts when it names
            // the From address.
            const byId = identities.find((id) => id.id === identityId);
            if (byId && (targetAccountId === this.c.accountId || !fromEmail || emailMatchesLogin(byId.email, fromEmail))) {
              matchingIdentity = byId;
            }
          }
          if (!matchingIdentity) {
            // Addresses compared as the server does: regardless of case.
            const target = fromEmail || this.c.username;
            matchingIdentity = identities.find((id) => emailMatchesLogin(id.email, target));
          }
          if (!matchingIdentity && fromEmail) {
            // A sub-addressed From or one covered by a wildcard identity, the
            // other ways resolveSendAccountId picks an account.
            const from = splitMailbox(fromEmail).email.toLowerCase();
            matchingIdentity = identities.find((id) => identityEmailIsSubAddressOf(id.email, from))
              ?? identities.find((id) => identityEmailIsWildcardFor(id.email, from));
          }
          finalIdentityId = matchingIdentity?.id || identities[0].id;
          identityReplyTo = matchingIdentity?.replyTo || identities[0].replyTo;
          identityEmail = (matchingIdentity || identities[0]).email;
          identityName = (matchingIdentity || identities[0]).name;
        }
      }
    }
    // The header From. A composer that had no identity loaded (after a short
    // outage, #1377) passes none, and an OAuth login has no username to fall
    // back on: the identity picked above stands in. Without any address the
    // server would refuse the message only after it was saved and submitted.
    const concreteIdentityEmail = identityEmail && !identityEmail.includes('*') ? identityEmail : undefined;
    const senderEmail = fromEmail || concreteIdentityEmail || this.c.username;
    if (!splitMailbox(senderEmail).email.includes('@')) {
      throw new Error('No sender address could be found for this message. Reload the page and try again.');
    }
    // The MAIL FROM the server derives from the identity when the envelope is
    // omitted. A wildcard identity (RFC 8621 §6, "*@example.com") names no
    // concrete address, so the header From stands in for it.
    const identityMailFrom = concreteIdentityEmail ?? splitMailbox(senderEmail).email;

    // Per RFC 8621 §4.1.2.3 inReplyTo/references are arrays of bare msg-ids
    // (no angle brackets). Stalwart may return them either way, so normalize.
    // The server writes them into the header as they are: an id with white
    // space or a control character in it is dropped (isThreadingMessageId).
    const normalizedInReplyTo = inReplyTo?.map(stripMessageIdBrackets).filter(isThreadingMessageId);
    const normalizedReferences = references?.map(stripMessageIdBrackets).filter(isThreadingMessageId);

    const sanitizedFromName = sanitizeDisplayName(fromEmail ? fromName : fromName || identityName);
    // Always create a new email with the final body content
    const emailCreate: Record<string, unknown> = {
      from: [{ ...(sanitizedFromName ? { name: sanitizedFromName } : {}), email: senderEmail }],
      replyTo: identityReplyTo?.length ? identityReplyTo : undefined,
      to: to.map((recipient) => splitMailbox(recipient)),
      // RFC 5322 §3.6.3: To/Cc carry an address-list (non-empty). Sending
      // cc:[] makes the server emit a literal `Cc:` header with no addresses,
      // which is malformed and a spam signal. Omit the field when empty.
      cc: cc?.length ? cc.map((recipient) => splitMailbox(recipient)) : undefined,
      bcc: bcc?.length ? bcc.map((recipient) => splitMailbox(recipient)) : undefined,
      subject,
      messageId: [options?.messageId ?? generateMessageId(senderEmail)],
      inReplyTo: normalizedInReplyTo?.length ? normalizedInReplyTo : undefined,
      references: normalizedReferences?.length ? normalizedReferences : undefined,
      // Plugins' keywords first, so none can stand in for the host's own.
      keywords: { ...outgoingKeywordMap(options?.keywords), [KEYWORD_SEEN]: true, [KEYWORD_DRAFT]: true },
      mailboxIds: { [draftsMailbox.id]: true },
    };

    if (options?.requestReadReceipt) {
      // RFC 8098: ask the recipient's client to return a Message Disposition
      // Notification to our address. JMAP lets us set the raw header on create
      // via the "header:<Name>:asText" property form.
      emailCreate["header:Disposition-Notification-To:asText"] = senderEmail;
    }

    Object.assign(emailCreate, messagePriorityHeaders(options?.priority));
    Object.assign(emailCreate, withLabelHeaders(customHeaderProperties(options?.headers), options?.labelHeaders));

    // Signature images, for every surface that sends. Here, so they go into
    // the sending account right before the message that needs them, and the
    // organisation's rules on attached files don't count a logo. A copy
    // already on the server has them.
    const originalParts = attachments;
    let pictureSource: string | undefined;
    const linked: string[] = [];
    if (htmlBody && !options?.existingCopyId) {
      // The outbox keeps the marked links until the sending login is online.
      if (!IS_LITE && hasMarkedSignatureImage(htmlBody)) {
        const { canEmbedSignatureImages, fetchSignatureImage, loadSignatureImageConfig, reportSignatureLinks } = await import('@/lib/signature-image-fetch');
        let signature: string | null | undefined;
        try {
          await loadSignatureImageConfig();
          if (canEmbedSignatureImages()) {
            const own = targetAccountId === this.c.accountId ? identityList ?? []
              : await this.c.api.getIdentities({ failures: 'throw' });
            signature = signatureSender(own, this.c.username, splitMailbox(senderEmail).email, identityId)?.htmlSignature;
          }
        } catch (error) {
          // A disconnected outbox waits. A server refusal leaves the pictures linked.
          if (isNetworkFailure(error) && (error as Error).name !== 'GatewayError') throw new SendNotStartedError(error);
        }
        const embedded = await embedSignatureImages(htmlBody, fetchSignatureImage, {
          scope: 'outbox', signature, ...signatureImageLimits(this.c.api, attachments ?? []),
        });
        htmlBody = embedded.html;
        if (reportSignatureLinks()) linked.push(...embedded.failed);
      } else if (htmlBody.includes(SIGNATURE_EMBED_CLASS)) {
        htmlBody = linkedForSigning(htmlBody);
      }
      const source = htmlBody;
      if (source.includes(SIGNATURE_IMAGE_SOURCE)) pictureSource = source;
      const inlined = await this.#beforeSubmission(() => inlineSignatureImages(source,
        file => this.c.api.uploadBlob(file, { accountId: targetAccountId, noHold: true }),
        url => linked.push(url)));
      htmlBody = inlined.html;
      if (inlined.parts.length) attachments = [...(attachments ?? []), ...inlined.parts];
    }

    // Images the HTML shows by cid: go into a multipart/related beside it,
    // or recipients don't see them (#1451).
    const sendStructure = relatedBodyStructure(htmlBody, attachments);
    if (sendStructure) {
      emailCreate.bodyValues = {
        [TEXT_PART_ID]: { value: body },
        [HTML_PART_ID]: { value: htmlBody },
      };
      emailCreate.bodyStructure = sendStructure;
    } else {
      if (htmlBody) {
        // Send as multipart/alternative with both text and HTML
        emailCreate.bodyValues = {
          "text": { value: body },
          "html": { value: htmlBody },
        };
        emailCreate.textBody = [{ partId: "text", type: "text/plain" }];
        emailCreate.htmlBody = [{ partId: "html", type: "text/html" }];
      } else {
        emailCreate.bodyValues = { "1": { value: body } };
        emailCreate.textBody = [{ partId: "1", type: "text/plain" }];
      }

      if (attachments?.length) {
        emailCreate.attachments = attachmentParts(attachments);
      }
    }

    const methodCalls: Call[] = [];

    // Use onSuccessUpdateEmail to move from Drafts to Sent after submission.
    // This ensures SMTP send happens before the email lands in Sent, avoiding
    // issues with servers that encrypt on append (e.g. Stalwart). See #188.
    const onSuccessUpdateEmail = {
      "#1": {
        ...mailboxIdsReplacement(sentMailbox.id),
        [keywordPointer(KEYWORD_DRAFT)]: null,
      },
    };
    // Without a Sent copy the copy goes once the submission is made.
    const onSuccess = options?.noSentCopy
      ? { onSuccessDestroyEmail: ["#1"] }
      : { onSuccessUpdateEmail };

    // An explicit envelope is only sent when MAIL FROM should differ from the
    // identity's address (a From override, e.g. replying from a catch-all
    // alias without its own Identity) or carries SMTP parameters. JMAP §7.5:
    // when `envelope` is omitted the server derives mailFrom itself.
    const buildSubmissionCreate = (emailRef: string, mailFrom: string): Record<string, unknown> => {
      const create: Record<string, unknown> = { emailId: emailRef, identityId: finalIdentityId };
      const parameters = submissionEnvelopeParameters(options, holdForSeconds?.());
      const hasMailFromParams = Object.keys(parameters.mailFrom).length > 0;
      const hasRcptToParams = Object.keys(parameters.rcptTo).length > 0;
      if (hasMailFromParams || hasRcptToParams || mailFrom.toLowerCase() !== identityMailFrom.toLowerCase()) {
        const envelopeRecipients = normalizeEnvelopeRecipients([...to, ...(cc || []), ...(bcc || [])]);
        create.envelope = {
          mailFrom: {
            email: mailFrom,
            ...(hasMailFromParams ? { parameters: parameters.mailFrom } : {}),
          },
          rcptTo: hasRcptToParams
            ? envelopeRecipients.map((r) => ({ ...r, parameters: parameters.rcptTo }))
            : envelopeRecipients,
        };
      }
      return { "1": create };
    };
    const firstMailFrom = requestedMailFrom || identityMailFrom;
    // The account the submission is created in — the shared account when
    // sending from a shared identity. Returned so undo/send-now can address it
    // directly instead of searching for it. See #874.
    const submissionAccountId = this.getSubmissionAccountId(targetAccountId);

    // The old draft is destroyed in a separate request only after the
    // submission succeeded (see below, #849). Destroying it up front in the
    // same request meant a failed create/submission - e.g. the outgoing email
    // referencing part blobs of that very draft, which die with it - still
    // deleted the user's only copy of the message.
    const existingCopyId = options?.existingCopyId;
    if (!existingCopyId) {
      methodCalls.push(call("Email/set", {
        accountId: targetAccountId,
        create: { [emailId]: emailCreate },
      }));
    }
    methodCalls.push(call("EmailSubmission/set", {
      accountId: submissionAccountId,
      create: buildSubmissionCreate(existingCopyId ?? `#${emailId}`, firstMailFrom),
      ...onSuccess,
    }, "1"));
    // Which recipients the server took. A refused one is lost without a
    // bounce while the create succeeds and files the message in Sent.
    methodCalls.push(deliveryStatusCall(submissionAccountId, "1"));

    // When sending a saved draft, cleanup must be the first request after
    // confirmation. Closing the page during a settings lookup would leave
    // the old draft ready to send again.
    const checkFiling = async () => !delayedUntil && !options?.noSentCopy
      && this.#encryptsUploads(targetAccountId).catch(() => undefined);
    const draftFiling = draftId ? await checkFiling() : undefined;

    let response = await this.#submissionRequest(methodCalls);

    // The message exists in Drafts from here on, sent or not. Two refusals of
    // the submission can be worked around by submitting that copy once more:
    // - overQuota: Stalwart 1.0 counts every submission record against a
    //   per-account limit, so remove the ones that can go and try again;
    // - a MAIL FROM other than the identity's own address (RFC 8621 §7.5.1
    //   forbiddenMailFrom; Stalwart always refuses it, as forbiddenFrom): use
    //   the identity's address - the composer warns about this before sending
    //   (#1009).
    // Stalwart checks the quota first, so both can happen, one after the other.
    const draftCopyId = existingCopyId ?? response.methodResponses
      ?.find(([name]) => name === 'Email/set')?.[1]?.created?.[emailId]?.id as string | undefined;
    let mailFrom = firstMailFrom;
    let madeRoom = false;
    for (;;) {
      const refusal = submissionCreateError(response, '1');
      if (!draftCopyId || !refusal) break;
      if (refusal.type === 'overQuota' && !madeRoom) {
        madeRoom = true;
        await this.#makeRoomForSubmission(submissionAccountId);
      } else if (
        (refusal.type === 'forbiddenMailFrom' || refusal.type === 'forbiddenFrom') &&
        // Stalwart refuses a hold beyond its limit as forbiddenMailFrom too:
        // another address doesn't change that.
        parseHoldLimit(refusal.description) === null &&
        mailFrom.toLowerCase() !== identityMailFrom.toLowerCase()
      ) {
        debug.warn('email', `[sendEmail] server refused ${mailFrom} as MAIL FROM (${refusal.type}), sending with ${identityMailFrom}`);
        mailFrom = identityMailFrom;
      } else {
        break;
      }
      const retry = await this.#submissionRequest([call("EmailSubmission/set", {
        accountId: submissionAccountId,
        create: buildSubmissionCreate(draftCopyId, mailFrom),
        ...onSuccess,
      }, "1"), deliveryStatusCall(submissionAccountId, "1")]).catch((error: unknown) => {
        // The copy is in Drafts already. "Not started" would queue the message
        // in the outbox, which sends a fresh copy next to it (#2125).
        throw error instanceof SendNotStartedError ? error.cause ?? new Error(error.message) : error;
      });
      response = {
        ...retry,
        methodResponses: [
          ...response.methodResponses.filter(([name]) => name === 'Email/set'),
          ...(retry.methodResponses ?? []),
        ],
      };
    }

    // The get goes on its own: it fails whenever the create did, and must not
    // count as a failed send or filing either way.
    const statusReadBack = takeDeliveryStatus(response);
    response = statusReadBack.response;

    let createdEmailId: string | undefined = existingCopyId;
    let emailSubmissionId: string | undefined;
    let serverSendAt: string | undefined;
    let filingError: string | undefined;

    // The outgoing copy is created in Drafts, next to the user's own draft.
    // When the submission fails it never moves to Sent, so it is removed
    // before the failure is reported; the user's draft is kept for the retry.
    const { failure, filing } = sendMethodErrors(response.methodResponses);
    // A server that files the message in Sent only when it goes out, like the
    // Gmail backend of legacy-proxy, refuses the filing of the copy with
    // `forbidden` while the submission is still pending (bulwarkmail/legacy-proxy#65).
    // Nothing is left over: the copy leaves Drafts once the message is sent.
    // Stalwart files a held send right away, so a refusal there stays a
    // warning, as does any other refusal.
    const submitted = response.methodResponses?.find(([name]) => name === 'EmailSubmission/set')?.[1]?.created?.['1'];
    const filingDeferred = !!delayedUntil && submitted?.undoStatus === 'pending'
      && !this.c.api.hasAccountCapability('urn:stalwart:jmap', submissionAccountId);
    // Retry only an explicit size refusal before a copy or submission exists.
    if (pictureSource && !draftCopyId && !submitted && failure?.type === 'tooLarge') {
      const fallback = signatureImageLinks(pictureSource);
      if (fallback) {
        const result = await this.sendEmail(to, subject, body, cc, bcc, identityId, fromEmail, draftId, fromName,
          fallback.html, originalParts, inReplyTo, references, delayedUntil, envelopeMailFrom, options);
        const linkedSignatureImages = [...new Set([...linked, ...fallback.urls])];
        signatureLinksSent.notify(linkedSignatureImages);
        return { ...result, linkedSignatureImages };
      }
    }
    if (failure) {
      console.error('[sendEmail] JMAP method error:', failure);
      await this.#discardUnsentCopy(draftCopyId, targetAccountId);
      // A part that died with its message: nothing went out, so once more with
      // the parts the draft has now.
      if (failure.type === 'blobNotFound' && draftId && !options?.partsRepointed) {
        const fresh = await this.#withPartsOfDraft(attachments, draftId, options?.draftAccountId);
        if (fresh !== attachments) {
          return this.sendEmail(to, subject, body, cc, bcc, identityId, fromEmail, draftId, fromName, htmlBody, fresh, inReplyTo, references, delayedUntil, envelopeMailFrom, { ...options, partsRepointed: true });
        }
      }
      const propsHint = failure.properties?.length ? ` (properties: ${failure.properties.join(', ')})` : '';
      throw jmapError(`${failure.description || `Failed to send email: ${failure.type}`}${propsHint}`, failure);
    }
    if (filing) {
      console.error('[sendEmail] post-send method error:', filing);
      filingError = filing.description || filing.type || 'post-send filing failed';
    }

    if (response.methodResponses) {
      for (const [methodName, result] of response.methodResponses) {
        if (result.notCreated && Object.keys(result.notCreated).length) {
          // Include method name + full error object so it's clear whether the
          // failure came from Email/set (draft create) or EmailSubmission/set
          // (actual send) and which JMAP error type/properties were returned.
          // Without this the user sees a generic "Failed to send" toast and
          // the draft sits in Drafts with no indication of why (#303).
          const errors = result.notCreated as Record<string, {
            type?: string;
            description?: string;
            properties?: string[];
          }>;
          const firstError = Object.values(errors)[0];
          console.error(
            `[sendEmail] ${methodName} notCreated:`,
            JSON.stringify(errors, null, 2),
          );
          // Nothing was sent, so the copy made for this attempt goes; the
          // user's own draft (`draftId`) stays. Each attempt makes a new copy,
          // so keeping them piled up duplicates in Drafts.
          await this.#discardUnsentCopy(draftCopyId, targetAccountId);
          this.throwIfHoldTooLong(firstError, submissionAccountId);
          if (methodName === 'EmailSubmission/set' && firstError?.type === 'overQuota') {
            throw this.#submissionQuotaError(firstError.description, submissionAccountId);
          }
          const propsHint = firstError?.properties?.length
            ? ` (properties: ${firstError.properties.join(', ')})`
            : '';
          const typeHint = firstError?.type ? ` [${firstError.type}]` : '';
          throw jmapError(
            `${firstError?.description || firstError?.type || 'Failed to send email'}${typeHint}${propsHint}`,
            firstError,
          );
        }

        // Post-submission filing problems (the implicit Email/set from
        // onSuccessUpdateEmail, or destroying the old draft) must not fail
        // the send - the message already left - but they must not stay
        // silent either: a silently rejected filing/cleanup is exactly how
        // "sent mail still sits in Drafts" reports look (#592, #588's
        // sibling note in 4dc76bbb). Log the details and surface a warning
        // to the caller.
        if (result.notUpdated && Object.keys(result.notUpdated).length) {
          const refused = Object.entries(result.notUpdated as Record<string, { type?: string; description?: string }>)
            .filter(([id, err]) => !(filingDeferred && methodName === 'Email/set' && id === createdEmailId && err?.type === 'forbidden'));
          if (refused.length) {
            console.error(`[sendEmail] ${methodName} notUpdated:`, JSON.stringify(Object.fromEntries(refused), null, 2));
            const first = refused[0][1];
            filingError = filingError ?? (first?.description || first?.type || 'post-send filing failed');
          }
        }
        if (result.notDestroyed && Object.keys(result.notDestroyed).length) {
          console.error(`[sendEmail] ${methodName} notDestroyed (old draft):`, JSON.stringify(result.notDestroyed, null, 2));
          const first = Object.values(result.notDestroyed as Record<string, { type?: string; description?: string }>)[0];
          filingError = filingError ?? (first?.description || first?.type || 'old draft cleanup failed');
        }

        if (methodName === 'Email/set' && result.created?.[emailId]?.id) {
          createdEmailId = result.created[emailId].id;
        }
        if (methodName === 'EmailSubmission/set' && result.created?.['1']?.id) {
          emailSubmissionId = result.created['1'].id;
          serverSendAt = result.created['1'].sendAt;
        }
      }
    }

    // No EmailSubmission came back - a method error, or no answer for it at
    // all. Nothing confirms the message left: report a failure and keep the
    // old draft rather than replacing it as if the send had worked.
    if (!emailSubmissionId) {
      throw new SendUnconfirmedError();
    }

    // Every recipient refused: nothing was queued, so nothing goes out, held
    // or not, and no bounce will tell (#1123). That is a failed send. The copy
    // made for it goes, as after any failed send - onSuccessUpdateEmail filed
    // it in Sent, where it passes for a sent message - while the user's draft
    // stays and the composer keeps the text, so the address can be fixed and
    // the message sent again. The record can neither go out nor be cancelled.
    const { rejected, all: noneAccepted } = rejectedRecipients(statusReadBack.deliveryStatus);
    if (noneAccepted) {
      console.error('[sendEmail] every recipient refused:', JSON.stringify(rejected));
      await this.#discardUnsentCopy(createdEmailId ?? draftCopyId, targetAccountId);
      if (this.c.api.hasAccountCapability('urn:stalwart:jmap', submissionAccountId)) {
        await this.destroyEmailSubmissions([emailSubmissionId], submissionAccountId);
      }
      throw new RecipientsRejectedError(rejected);
    }

    // Where the account encrypts uploads, the message onSuccessUpdateEmail
    // moved to Sent is filed once more by import after the old draft went, so
    // that encryption at rest applies to it (#fileImmediateSend). Its record
    // stays until that went through: when the page closes before, or can't
    // read the setting now, the prune files the message.
    const fileSentCopy = !!createdEmailId && (draftId ? draftFiling : await checkFiling());

    // An immediate send's submission record has done its job once the
    // request that created it returned: the message is queued and filed, and
    // with no hold there is nothing to cancel. Stalwart 1.0 stops accepting
    // submissions once an account holds `maxSubmissions` records, so drop it
    // now. Stalwart's destroy only removes the record, never the queued
    // message; other servers are left to the prune. Decided by the request,
    // not the created undoStatus (see prunableSubmissionIds).
    const submissionToDestroy = !delayedUntil && fileSentCopy === false &&
      this.c.api.hasAccountCapability('urn:stalwart:jmap', submissionAccountId)
      ? emailSubmissionId
      : undefined;

    // The message is out (or scheduled) - now it is safe to drop the old
    // draft. A failure here leaves an orphan in Drafts, which is reported as
    // a filing warning rather than a failed send (#849). The submission
    // record rides along, and nothing about it may turn into a warning.
    if (draftId && createdEmailId && await this.isDraftVersion(draftId, options?.draftAccountId, options?.draftBlobId)) {
      // A draft still on the device is answered by the device, which can't
      // remove a record on the server: that one goes on its own.
      const recordAlongside = submissionToDestroy && !isStandInId(draftId) ? submissionToDestroy : undefined;
      if (submissionToDestroy && !recordAlongside) await this.destroyEmailSubmissions([submissionToDestroy], submissionAccountId);
      try {
        const cleanupCalls: Call[] = [
          call("Email/set", { accountId: options!.draftAccountId!, destroy: [draftId] }),
        ];
        if (recordAlongside) {
          cleanupCalls.push(submissionDestroyCall([recordAlongside], submissionAccountId, "1"));
        }
        const destroyResponse = await sendBatch(this.c.transport, cleanupCalls);
        const destroyResult = answerFor(destroyResponse, "0")?.[1];
        if (destroyResult?.notDestroyed && Object.keys(destroyResult.notDestroyed).length) {
          console.error('[sendEmail] old draft cleanup notDestroyed:', JSON.stringify(destroyResult.notDestroyed, null, 2));
          const first = Object.values(destroyResult.notDestroyed as Record<string, { type?: string; description?: string }>)[0];
          filingError = filingError ?? (first?.description || first?.type || 'old draft cleanup failed');
        }
        if (recordAlongside) readSubmissionDestroy(destroyResponse, "1");
      } catch (err) {
        console.error('[sendEmail] old draft cleanup failed:', err);
        filingError = filingError ?? 'old draft cleanup failed';
      }
    } else if (submissionToDestroy) {
      await this.destroyEmailSubmissions([submissionToDestroy], submissionAccountId);
    }
    if (fileSentCopy && createdEmailId) {
      createdEmailId = await this.#fileImmediateSend(emailSubmissionId, createdEmailId, targetAccountId, submissionAccountId, fileSentCopy);
    }

    if (delayedUntil && emailSubmissionId && !serverSendAt) {
      serverSendAt = await this.#getEmailSubmissionSendAt(emailSubmissionId, submissionAccountId);
    }
    if (delayedUntil && !options?.noSentCopy) this.#fileWhenReleased(emailSubmissionId, submissionAccountId, serverSendAt);

    const linkedSignatureImages = linked.length ? [...new Set(linked)] : undefined;
    if (linkedSignatureImages) signatureLinksSent.notify(linkedSignatureImages);
    // Some recipients refused: the others get the message, the caller says
    // who doesn't.
    const rejectedRecipientsResult = rejected.length ? rejected : undefined;
    return delayedUntil
      ? { scheduled: true, emailId: createdEmailId, emailAccountId: targetAccountId, emailSubmissionId, sendAt: serverSendAt, submissionAccountId, filingError, linkedSignatureImages, rejectedRecipients: rejectedRecipientsResult }
      : { scheduled: false, emailId: createdEmailId, emailAccountId: targetAccountId, emailSubmissionId, submissionAccountId, filingError, linkedSignatureImages, rejectedRecipients: rejectedRecipientsResult };
  }
  /**
   * Send an RFC 8098 Message Disposition Notification (read receipt) in reply
   * to a message that carried a Disposition-Notification-To header. Builds the
   * multipart/report, uploads it as a blob, imports it into Drafts, then submits
   * it with an explicit envelope (MAIL FROM = our identity, RCPT TO = the
   * requesting address).
   */
  async sendReadReceipt(params: {
    to: string;
    fromEmail: string;
    fromName?: string;
    identityId: string;
    originalMessageId?: string | string[];
    originalSubject?: string;
    originalRecipient?: string;
    automatic?: boolean;
    subject?: string;
    humanText?: string;
  }): Promise<void> {
    const targetAccountId = this.c.accountId;
    const { buildMdnMessage } = await import("@/lib/mdn");
    const raw = buildMdnMessage(params);

    const file = new File([raw], "receipt.eml", { type: "message/rfc822" });
    const { blobId } = await this.c.api.uploadBlob(file);

    const mailboxes = await this.c.api.getMailboxes();
    const targetMailbox = mailboxes.find(mb => mb.role === 'sent') || mailboxes[0];
    if (!targetMailbox) throw new Error('No mailbox available for MDN import');
    // In Drafts until it went, then moved to Sent and filed there, as sendEmail
    // does: imported straight into Sent, an account with encryption at rest
    // sent it encrypted to the requester (#188).
    const draftsMailbox = mailboxes.find(mb => mb.role === 'drafts');

    const emailId = await this.c.api.importEmail(
      blobId,
      { [(draftsMailbox ?? targetMailbox).id]: true },
      draftsMailbox ? { [KEYWORD_SEEN]: true, [KEYWORD_DRAFT]: true } : { [KEYWORD_SEEN]: true },
      targetAccountId
    );
    if (!emailId) throw new Error('MDN import failed');

    const subId = `mdnsub-${Date.now()}`;
    const submit = () => submitting(sendBatch(this.c.transport, [
      call("EmailSubmission/set", {
        accountId: targetAccountId,
        create: {
          [subId]: {
            emailId,
            identityId: params.identityId,
            envelope: {
              mailFrom: { email: params.fromEmail },
              rcptTo: [{ email: params.to }],
            },
          },
        },
        ...(draftsMailbox ? {
          onSuccessUpdateEmail: {
            [`#${subId}`]: {
              ...mailboxIdsReplacement(targetMailbox.id),
              [keywordPointer(KEYWORD_DRAFT)]: null,
            },
          },
        } : {}),
      }),
    ]));
    let response = await submit();
    if (submissionCreateError(response, subId)?.type === 'overQuota') {
      await this.#makeRoomForSubmission(targetAccountId, { automatic: params.automatic });
      response = await submit();
    }
    const [name, result] = answerFor(response, '0') ?? [];
    const error: JmapErrorInfo | undefined = name === 'error' ? result : result?.notCreated?.[subId];
    if (error) {
      // Nothing went out: take the receipt back out. In Sent it would pass
      // for a sent one, in Drafts it would stay behind.
      await this.#discardUnsentCopy(emailId, targetAccountId);
      if (name === 'EmailSubmission/set' && error.type === 'overQuota') throw this.#submissionQuotaError(error.description, targetAccountId);
      throw jmapError(`MDN submission failed: ${error.description || error.type || 'unknown'}`, error);
    }
    if (name !== 'EmailSubmission/set' || !result?.created?.[subId]?.id) throw new SendUnconfirmedError();
    await this.#fileImmediateSend(result.created[subId].id, emailId, targetAccountId);
  }
  getMaxDelayedSend(accountId?: string): number {
    return this.c.api.getMaxDelayedSend(accountId);
  }
  /** getMaxDelayedSend, after asking a server that hides its limit. Never rejects: without an answer the known limit stands. */
  async findMaxDelayedSend(accountId?: string): Promise<number> {
    try {
      return await this.#learnMaxDelayedSend(accountId);
    } catch (error) {
      debug.warn('email', '[findMaxDelayedSend] the server did not name its limit', error);
      return this.getMaxDelayedSend(accountId);
    }
  }
  async #learnMaxDelayedSend(accountId?: string): Promise<number> {
    const submissionAccountId = this.getSubmissionAccountId(accountId);
    if (this.c.api.hidesMaxDelayedSend(submissionAccountId)) {
      const limit = await this.#askHoldLimit(submissionAccountId);
      if (limit !== null) this.c.learnedMaxDelayedSend.set(submissionAccountId, limit);
    }
    return this.getMaxDelayedSend(submissionAccountId);
  }
  /**
   * The hold limit Stalwart enforces, which only its refusal names. The
   * question is a submission held longer than any limit: MAIL FROM refuses it
   * before a recipient is looked at or anything is queued. In case a server
   * does take the hold, the recipient is a mailbox that doesn't exist, and a
   * submission without an accepted recipient isn't queued either. Only a
   * domain that takes mail for every address is left, and there it is cancelled.
   */
  async #askHoldLimit(accountId: string): Promise<number | null> {
    const found = await sendBatch(this.c.transport, [
      call('Identity/get', { accountId, properties: ['id', 'email'] }),
      call('Email/query', { accountId, sort: [{ property: 'size', isAscending: true }], limit: 1 }, '1'),
    ], undefined, { networkOnly: true });
    const identities = (resultOf(answerFor(found, '0'), 'Identity/get')?.list ?? []) as Identity[];
    const identity = identities.find(({ email }) => email && !email.includes('*'));
    const emailId = resultOf(answerFor(found, '1'), 'Email/query')?.ids?.[0];
    if (!identity || !emailId) return null;
    const nobody = `no-such-mailbox-${Date.now().toString(36)}${identity.email.slice(identity.email.lastIndexOf('@'))}`;
    const ask = () => sendBatch(this.c.transport, [
      call('EmailSubmission/set', {
        accountId,
        create: {
          limit: {
            emailId,
            identityId: identity.id,
            envelope: createDelayedSubmissionEnvelope(identity.email, HOLD_BEYOND_ANY_LIMIT, [nobody]),
          },
        },
      }),
      deliveryStatusCall(accountId, 'limit'),
    ], undefined, { networkOnly: true });
    let { response, deliveryStatus } = takeDeliveryStatus(await ask());
    if (submissionCreateError(response, 'limit')?.type === 'overQuota') {
      await this.#makeRoomForSubmission(accountId);
      ({ response, deliveryStatus } = takeDeliveryStatus(await ask()));
    }
    const taken = resultOf(answerFor(response, '0'), 'EmailSubmission/set')?.created?.limit?.id;
    if (taken) {
      if (rejectedRecipients(deliveryStatus).all) {
        await this.destroyEmailSubmissions([taken], accountId);
      } else {
        await this.cancelEmailSubmission(taken, accountId).catch(() => this.cancelEmailSubmission(taken, accountId));
      }
      return HOLD_BEYOND_ANY_LIMIT;
    }
    const refusal = submissionCreateError(response, 'limit');
    if (refusal?.type === 'overQuota') throw this.#submissionQuotaError(refusal.description, accountId);
    return parseHoldLimit(refusal?.description);
  }
  /**
   * Turn a "hold time exceeds maximum" rejection into ScheduleTooLateError
   * and remember the limit, so the picker offers only times that work.
   */
  throwIfHoldTooLong(error: { description?: string } | undefined, accountId?: string): void {
    const limit = parseHoldLimit(error?.description);
    if (limit === null) return;
    this.c.learnedMaxDelayedSend.set(this.getSubmissionAccountId(accountId), limit);
    throw new ScheduleTooLateError(limit);
  }
  hasDelayedSend(accountId?: string): boolean {
    const submissionCapability = this.#getSubmissionCapability(accountId);
    const submissionExtensions = submissionCapability?.submissionExtensions;
    const hasFutureRelease = this.#hasSubmissionExtension(submissionExtensions, 'FUTURERELEASE');

    return !!submissionCapability
      && hasFutureRelease
      && this.getMaxDelayedSend(accountId) > 0;
  }
  async #validateDelayedUntil(delayedUntil: string, accountId?: string): Promise<() => number> {
    // An Undo delay counts from now, however long the questions before the
    // send took (lib/outgoing/undo-delay.ts), and keeps its full length even
    // after uploads or preparation.
    const undoSeconds = undoDelaySeconds(delayedUntil);
    if (undoSeconds !== undefined) {
      const maxDelayedSend = this.getMaxDelayedSend(accountId);
      if (!this.hasDelayedSend(accountId) || maxDelayedSend <= 0) {
        throw new Error('Scheduled send is not supported for this account');
      }
      const seconds = Math.max(1, Math.min(undoSeconds + UNDO_HOLD_MARGIN_SECONDS, maxDelayedSend));
      return () => seconds;
    }
    const time = new Date(delayedUntil).getTime();
    if (!Number.isFinite(time)) {
      throw new Error('Scheduled send time is invalid');
    }
    const now = Date.now();
    if (time <= now) {
      throw new Error('Scheduled send time must be in the future');
    }
    const maxDelayedSend = this.getMaxDelayedSend(accountId);
    if (!this.hasDelayedSend(accountId) || maxDelayedSend <= 0) {
      throw new Error('Scheduled send is not supported for this account');
    }
    if (time > now + maxDelayedSend * 1000) {
      const found = await this.#beforeSubmission(() => this.#learnMaxDelayedSend(accountId));
      if (time > now + found * 1000) throw new ScheduleTooLateError(found);
    }
    return () => Math.max(1, Math.ceil((time - Date.now()) / 1000));
  }
  async #getEmailSubmissionSendAt(submissionId: string, accountId?: string): Promise<string | undefined> {
    // Read back after the submission: the message is on its way whatever
    // happens here, so a failure (the network gone a moment later) must
    // never turn the send into a failed one (#523).
    try {
      const result = await submissions.getEmailSubmissions<{ sendAt?: string }, null>(this.c.transport,
        accountId ?? await this.#resolveSubmissionAccountId(submissionId), [submissionId], ['sendAt', 'undoStatus'],
        { onError: 'empty', empty: null });
      const submission = result?.list?.[0];
      return submission?.sendAt;
    } catch (error) {
      debug.warn('email', 'Could not read back the hold of a sent message:', error);
      return undefined;
    }
  }
  /**
   * A step of a send before the submission request: when it fails on the
   * network nothing has left, which the offline outbox has to know to try
   * again instead of marking the message "may have gone out" (#523).
   */
  async #beforeSubmission<T>(step: () => Promise<T>): Promise<T> {
    try {
      return await step();
    } catch (error) {
      if (isNetworkFailure(error)) throw new SendNotStartedError(error);
      throw error;
    }
  }
  /**
   * The request that sends: only a refusal without touching the network means
   * it didn't start. The device never answers it: the send may be on its way.
   * A failure the server may have come after is unconfirmed (submissionFailure).
   */
  async #submissionRequest(methodCalls: Call[], keepsCopy = true): Promise<JmapResponse> {
    try {
      return await sendBatch(this.c.transport, methodCalls, undefined, { networkOnly: true });
    } catch (error) {
      if (error instanceof Error && error.name === 'OfflineUnavailableError') throw new SendNotStartedError(error);
      throw submissionFailure(error, keepsCopy);
    }
  }
  async #getEmailSubmissionForReschedule(submissionId: string, accountId?: string): Promise<{ list?: Array<{ identityId?: string; envelope?: { mailFrom?: EnvelopeAddress | null; rcptTo?: EnvelopeAddress[] | null }; sendAt?: string }>; notFound?: string[] | null } | null> {
    return submissions.getEmailSubmissions<{ identityId?: string; envelope?: { mailFrom?: EnvelopeAddress | null; rcptTo?: EnvelopeAddress[] | null }; sendAt?: string }, null>(this.c.transport,
      accountId ?? await this.#resolveSubmissionAccountId(submissionId), [submissionId], ['identityId', 'envelope', 'sendAt'],
      { onError: 'empty', empty: null });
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
   * Order: an account named exactly `fromEmail` (only the own account or one
   * that can submit - a group principal without the submission capability
   * must send through the submission account and its matching identity,
   * #2734); then an account that owns an identity for the address - exact,
   * then sub-address, then wildcard, and a delegated (group/shared) account
   * before the primary one, since the primary may merely mirror the group's
   * identity; else the primary account. A sub-address of the member's own
   * address stays theirs even when a shared catch-all account has a wildcard
   * identity for the domain.
   */
  async resolveSendAccountId(fromEmail?: string): Promise<string> {
    if (!fromEmail) return this.c.accountId;
    const from = splitMailbox(fromEmail).email.toLowerCase();
    const named = Object.keys(this.c.accounts).find(id =>
      this.c.accounts[id]?.name?.toLowerCase() === from
      && (id === this.c.accountId || !!this.c.session?.accounts?.[id]?.accountCapabilities?.['urn:ietf:params:jmap:submission']),
    );
    if (named) return named;

    const delegated = Object.keys(this.c.accounts).filter(id =>
      id !== this.c.accountId
      && !!this.c.session?.accounts?.[id]?.accountCapabilities?.['urn:ietf:params:jmap:submission'],
    );
    if (delegated.length === 0) return this.c.accountId;

    const candidates = [...delegated, this.c.accountId];
    let identitiesByAccount: Array<[string, Identity[]]>;
    const cached = this.sendIdentitiesCache;
    if (cached && cached.expires > Date.now() && cached.key === candidates.join('\u0000')) {
      identitiesByAccount = cached.identitiesByAccount;
    } else {
      try {
        const response = await sendBatch(this.c.transport, candidates.map((id, i) => call("Identity/get", { accountId: id }, String(i))),
          ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:submission"],
        );
        identitiesByAccount = candidates.map((id, i) => {
          const [name, result] = response.methodResponses?.[i] ?? [];
          return [id, name === "Identity/get" ? ((result?.list ?? []) as Identity[]) : []];
        });
        // Draft autosave resolves on every save; identities rarely change.
        this.sendIdentitiesCache = {
          key: candidates.join('\u0000'),
          identitiesByAccount,
          expires: Date.now() + 60_000,
        };
      } catch (err) {
        debug.warn('email', '[sendEmail] could not load identities to pick the sending account', err);
        return this.c.accountId;
      }
    }

    for (const matches of [identityEmailMatchesExactly, identityEmailIsSubAddressOf, identityEmailIsWildcardFor]) {
      const hit = identitiesByAccount.find(([, list]) => list.some(identity => matches(identity.email, from)));
      if (hit) return hit[0];
    }
    return this.c.accountId;
  }
  getSubmissionAccountId(accountId?: string): string {
    // The requested (mail) account may not host EmailSubmission objects — JMAP
    // allows submission to live in a separate account (session
    // primaryAccounts['…:submission']). Only honour the requested account when
    // it actually advertises the submission capability; otherwise fall back to
    // the account JMAP designates for submission.
    const submissionPrimary = this.c.session?.primaryAccounts?.['urn:ietf:params:jmap:submission'];
    if (accountId && this.c.session?.accounts?.[accountId]?.accountCapabilities?.['urn:ietf:params:jmap:submission']) {
      return accountId;
    }
    return submissionPrimary || accountId || this.c.accountId;
  }
  /**
   * Every account whose submissions this session can see: the primary
   * submission account plus each shared/group account that advertises the
   * submission capability in its own right.
   *
   * A delayed send composed from a shared identity is created in the *shared*
   * account (sendEmail passes the target account to getSubmissionAccountId),
   * so a scheduled-mail lookup that only ever asks the primary account misses
   * it entirely: the message stays pending on the server and goes out at
   * sendAt, but the UI cannot list, cancel or reschedule it. See #874.
   */
  #getSubmissionAccountIds(): string[] {
    const ids: string[] = [];
    const primary = this.getSubmissionAccountId();
    if (primary) ids.push(primary);
    for (const [accountId, account] of Object.entries(this.c.session?.accounts ?? {})) {
      if (ids.includes(accountId) || this.refusedSubmissionAccounts.has(accountId)) continue;
      if (account?.accountCapabilities?.['urn:ietf:params:jmap:submission']) ids.push(accountId);
    }
    return ids;
  }
  /**
   * Locate the account that actually holds a submission. Shared-account
   * submissions are invisible to (and not updatable through) the primary
   * account, which answers `notFound`. Resolved by asking each submission
   * account in turn, primary first.
   */
  async #resolveSubmissionAccountId(submissionId: string): Promise<string> {
    const accountIds = this.#getSubmissionAccountIds();
    if (accountIds.length <= 1) return accountIds[0] ?? this.getSubmissionAccountId();
    for (const accountId of accountIds) {
      try {
        const result = await submissions.getEmailSubmissions<{ id?: string }, null>(this.c.transport, accountId, [submissionId], ['id'],
          { onError: 'empty', empty: null });
        const list = result?.list;
        if (list?.length) return accountId;
      } catch {
        // An account that cannot answer for this submission is simply not the
        // owner; keep looking rather than failing the whole operation.
      }
    }
    return this.getSubmissionAccountId();
  }
  #getSubmissionCapability(accountId?: string): SubmissionCapability | undefined {
    const submissionAccountId = this.getSubmissionAccountId(accountId);
    return this.c.session?.accounts?.[submissionAccountId]?.accountCapabilities?.['urn:ietf:params:jmap:submission'] as SubmissionCapability | undefined;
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
  async copyEmailAcrossAccounts(
    emailId: string,
    fromAccountId: string,
    toAccountId: string,
    destMailboxId: string,
    options?: { keepOriginal?: boolean },
  ): Promise<string> {
    // Email/copy drops keywords unless the create sets them, so carry the
    // source's over — otherwise the moved message shows up as unread. All of
    // them: Stalwart 1.0 also takes the copy's `$hasattachment` /
    // `$hasnoattachment`, and with them its hasAttachment, only from here.
    const srcResp = await invoke(this.c.transport,
      call("Email/get", { accountId: fromAccountId, ids: [emailId], properties: ["keywords"] }),
      { onError: 'empty', empty: undefined },
    );
    const keywords = srcResp?.list?.[0]?.keywords ?? {};

    // No onSuccessDestroyOriginal: Stalwart destroyed the source with it even
    // when the copy failed (over quota, not found; seen on 0.16, not probed
    // on 1.x), so a failed move lost the message. Destroy the source only
    // once the copy exists.
    const response = await sendBatch(this.c.transport, [
      call("Email/copy", {
        fromAccountId,
        accountId: toAccountId,
        create: { c: { id: emailId, mailboxIds: { [destMailboxId]: true }, keywords } },
      }),
    ]);
    const [name, res] = answerAt(response) ?? [];
    if (name === "error") {
      throw new Error(res?.description || res?.type || "Failed to copy email across accounts");
    }
    const err = res?.notCreated?.c;
    if (err) {
      throw new Error(err.description || err.type || "Failed to copy email across accounts");
    }
    const id = res?.created?.c?.id;
    if (!id) {
      throw new Error("Email/copy succeeded but no ID returned");
    }
    if (options?.keepOriginal) return id;

    const destroyResponse = await mail.sendEmailSet(this.c.transport, { accountId: fromAccountId, destroy: [emailId] });
    mail.assertEmailSetSucceeded(destroyResponse, "remove the moved email from its old account");
    return id;
  }
  /**
   * Import a raw MIME message blob into the account. Pass `accountId` to
   * target a delegated account the caller has rights on (e.g. importing into
   * a shared mailbox owned by another user). When omitted, falls back to the
   * client's own primary account.
   */
  async importRawEmail(
    blob: Blob,
    mailboxIds: Record<string, boolean>,
    keywords?: Record<string, boolean>,
    accountId?: string,
    receivedAt?: string,
  ): Promise<string> {
    const targetAccountId = accountId || this.c.accountId;
    // First upload the blob. Blob uploads are scoped to an account too —
    // when importing into a delegated account, upload there so the resulting
    // blobId is visible to Email/import on that account.
    const file = new File([blob], 'message.eml', { type: 'message/rfc822' });
    const { blobId } = await this.c.api.uploadBlob(file, targetAccountId);

    // Then import via Email/import
    const response = await sendBatch(this.c.transport, [
      call('Email/import', {
        accountId: targetAccountId,
        emails: {
          'smime-import': {
            blobId,
            mailboxIds,
            keywords: keywords ?? { [KEYWORD_SEEN]: true },
            ...(receivedAt ? { receivedAt } : {}),
          },
        },
      }),
    ]);

    const importResult = answerAt(response)?.[1];
    if (importResult?.notCreated?.['smime-import']) {
      const err = importResult.notCreated['smime-import'];
      throw new Error(err.description || err.type || 'Failed to import email');
    }

    const emailId = importResult?.created?.['smime-import']?.id;
    if (!emailId) {
      throw new Error('Email import succeeded but no ID returned');
    }
    return emailId;
  }
  async importUploadedEmails(entries: UploadedEmailImport[], accountId?: string): Promise<UploadedEmailImportResult[]> {
    if (entries.length === 0) return [];
    const targetAccountId = accountId || this.c.accountId;
    const emails: Record<string, Record<string, unknown>> = {};
    entries.forEach((entry, i) => {
      emails[`imp${i}`] = {
        blobId: entry.blobId,
        mailboxIds: entry.mailboxIds,
        keywords: entry.keywords,
        ...(entry.receivedAt ? { receivedAt: entry.receivedAt } : {}),
      };
    });
    // networkOnly: an import has to reach the server. Nothing on this device can answer for it.
    const response = await sendBatch(this.c.transport, [
      call('Email/import', { accountId: targetAccountId, emails }),
    ], undefined, { transfer: true, networkOnly: true });
    const [name, result] = answerAt(response) ?? [];
    if (name !== 'Email/import') {
      throw jmapError(`Email/import failed: ${result?.description || result?.type || 'unknown'}`, result);
    }
    return entries.map((_, i) => {
      const created = result?.created?.[`imp${i}`];
      if (created?.id) return { id: created.id as string };
      const err = result?.notCreated?.[`imp${i}`];
      return { error: (err?.description || err?.type || 'Email/import returned nothing') as string, type: err?.type as string | undefined };
    });
  }
  /** Submit an already-imported email for delivery. */
  async submitEmail(emailId: string, identityId: string): Promise<void> {
    const submissionAccountId = this.getSubmissionAccountId();
    const submit = () => submitting(sendBatch(this.c.transport, [
      call('EmailSubmission/set', {
        accountId: submissionAccountId,
        create: { 'smime-submit': { emailId, identityId } },
      }),
    ]));
    let response = await submit();
    if (submissionCreateError(response, 'smime-submit')?.type === 'overQuota') {
      await this.#makeRoomForSubmission(submissionAccountId);
      response = await submit();
    }

    const answer = answerFor(response, '0');
    const refused = methodErrorOf(answer);
    if (refused) throw jmapError(refused.description || refused.type || 'Failed to submit email', refused);
    if (!answer) throw new Error('Failed to submit email: no response');
    const result = resultOf(answer, 'EmailSubmission/set');
    if (result?.notCreated?.['smime-submit']) {
      const err = result.notCreated['smime-submit'];
      if (err.type === 'overQuota') throw this.#submissionQuotaError(err.description, submissionAccountId);
      throw new Error(err.description || err.type || 'Failed to submit email');
    }
    // Only the created submission says it went.
    const submissionId = result?.created?.['smime-submit']?.id as string | undefined;
    if (!submissionId) throw new SendUnconfirmedError();
    await this.#destroyImmediateSubmission(submissionId, submissionAccountId);
  }
  /**
   * Import a raw S/MIME PGP/MIME message, move it to the Sent mailbox, and submit it.
   * Encapsulates the full import → update → submit flow.
   */
  async sendRawEmail(
    blob: Blob,
    identityId: string,
    sentMailboxId: string,
    draftMailboxId?: string,
    delayedUntil?: string,
    envelopeRecipients?: string[],
    /** The offline outbox found this message's copy on the server: submit that one. */
    existingCopyId?: string,
    /** Delivery notifications and required TLS, as the composer set them for the send a plugin completes. */
    submission?: RawSubmissionOptions,
  ): Promise<SendEmailResult> {
    const holdForSeconds = delayedUntil ? await this.#validateDelayedUntil(delayedUntil) : undefined;
    // Upload the raw message
    const file = new File([blob], 'message.eml', { type: 'message/rfc822' });
    const blobId = existingCopyId ? undefined : (await this.#beforeSubmission(() => this.c.api.uploadBlob(file))).blobId;

    // Import into Drafts first, then move to Sent after submission succeeds.
    // This avoids encrypt-on-append affecting the SMTP send. See #188.
    const importMailboxId = draftMailboxId || sentMailboxId;
    const identities = await this.#beforeSubmission(() => this.c.api.getIdentities());
    const identity = identities.find(item => item.id === identityId);
    const mailFrom = identity?.email || this.c.username;
    // These raw/S-MIME paths submit through the primary submission account, so
    // report that as the owning account rather than leaving it unset.
    const submissionAccountId = this.getSubmissionAccountId();

    const { emailId, submissionId: emailSubmissionId, sendAt, rejected } = await this.#importAndSubmitRaw(
      existingCopyId ? null : call('Email/import', {
        accountId: this.c.accountId,
        emails: {
          'raw-import': {
            blobId,
            mailboxIds: { [importMailboxId]: true },
            keywords: draftMailboxId ? { [KEYWORD_SEEN]: true, [KEYWORD_DRAFT]: true } : { [KEYWORD_SEEN]: true },
          },
        },
      }),
      existingCopyId ?? 'raw-import',
      submissionAccountId,
      (submitEmailId) => {
        const envelope = createDelayedSubmissionEnvelope(mailFrom, holdForSeconds?.(), envelopeRecipients, submission);
        return {
          accountId: submissionAccountId,
          create: {
            'raw-submit': {
              emailId: submitEmailId,
              identityId,
              ...(envelope ? { envelope } : {}),
            },
          },
          ...(draftMailboxId ? {
            onSuccessUpdateEmail: {
              '#raw-submit': {
                ...mailboxIdsReplacement(sentMailboxId),
                [keywordPointer(KEYWORD_DRAFT)]: null,
              },
            },
          } : {}),
        };
      },
      'Failed to send raw email',
    );
    let serverSendAt = sendAt;
    let sentEmailId = emailId;

    if (delayedUntil && emailSubmissionId && !serverSendAt) {
      serverSendAt = await this.#getEmailSubmissionSendAt(emailSubmissionId, submissionAccountId);
    }
    // As in sendEmail: the copy moved from Drafts to Sent is filed once more
    // by import, at once or when the hold ends.
    if (!draftMailboxId || !emailId) {
      await this.#destroyImmediateSubmission(emailSubmissionId, submissionAccountId, delayedUntil);
    } else if (delayedUntil) {
      this.#fileWhenReleased(emailSubmissionId, submissionAccountId, serverSendAt);
    } else {
      sentEmailId = await this.#fileImmediateSend(emailSubmissionId, emailId, this.c.accountId, submissionAccountId);
    }

    const rejectedRecipientsResult = rejected.length ? rejected : undefined;
    return delayedUntil
      ? { scheduled: true, emailId, emailAccountId: this.c.accountId, emailSubmissionId, sendAt: serverSendAt, submissionAccountId, isSmime: true, rejectedRecipients: rejectedRecipientsResult }
      : { scheduled: false, emailId: sentEmailId, emailAccountId: this.c.accountId, emailSubmissionId, submissionAccountId, isSmime: true, rejectedRecipients: rejectedRecipientsResult };
  }
  /**
   * Submit a raw email blob to the network via JMAP EmailSubmission without auto-archiving to Sent.
   */
  async submitRawEmail(
    blob: Blob,
    identityId: string,
    delayedUntil?: string,
    envelopeRecipients?: string[],
    /** The offline outbox found this message's copy on the server: submit that one. */
    existingCopyId?: string,
    /** As on sendRawEmail. */
    submission?: RawSubmissionOptions,
  ): Promise<SendEmailResult> {
    const mailboxes = await this.#beforeSubmission(() => this.c.api.getMailboxes());
    const draftsMailbox = mailboxes.find(mb => mb.role === 'drafts');
    if (!draftsMailbox) {
          throw new Error('Drafts mailbox not found');
        }

    const holdForSeconds = delayedUntil ? await this.#validateDelayedUntil(delayedUntil) : undefined;

    const file = new File([blob], 'message.eml', { type: 'message/rfc822' });
    const blobId = existingCopyId ? undefined : (await this.#beforeSubmission(() => this.c.api.uploadBlob(file))).blobId;

    const identities = await this.#beforeSubmission(() => this.c.api.getIdentities());
    const identity = identities.find(item => item.id === identityId);
    const mailFrom = identity?.email || this.c.username;
    const submissionAccountId = this.getSubmissionAccountId();

    //Temporarily import the raw email into Drafts to satisfy JMAP's requirement that an EmailSubmission references an existing Email.
    // The Email will be destroyed after submission.
    const { submissionId: emailSubmissionId, sendAt, rejected } = await this.#importAndSubmitRaw(
      existingCopyId ? null : call('Email/import', {
        accountId: this.c.accountId,
        emails: {
          'temp-submit': {
            blobId,
            mailboxIds: { [draftsMailbox.id]: true },
            keywords: { [KEYWORD_DRAFT]: true },
          },
        },
      }),
      existingCopyId ?? 'temp-submit',
      submissionAccountId,
      (submitEmailId) => {
        const envelope = createDelayedSubmissionEnvelope(mailFrom, holdForSeconds?.(), envelopeRecipients, submission);
        return {
          accountId: submissionAccountId,
          create: {
            'raw-submit': {
              emailId: submitEmailId,
              identityId,
              ...(envelope ? { envelope } : {}),
            },
          },
          //destroy the temporary email after submission to avoid leaving a draft behind.
          onSuccessDestroyEmail: ['#raw-submit'],
        };
      },
      'Failed to submit raw email',
    );
    let serverSendAt = sendAt;

    if (delayedUntil && emailSubmissionId && !serverSendAt) {
      serverSendAt = await this.#getEmailSubmissionSendAt(emailSubmissionId, submissionAccountId);
    }
    await this.#destroyImmediateSubmission(emailSubmissionId, submissionAccountId, delayedUntil);

    const rejectedRecipientsResult = rejected.length ? rejected : undefined;
    return delayedUntil
      ? { scheduled: true, emailSubmissionId, sendAt: serverSendAt, submissionAccountId, isSmime: true, rejectedRecipients: rejectedRecipientsResult }
      : { scheduled: false, emailSubmissionId, submissionAccountId, isSmime: true, rejectedRecipients: rejectedRecipientsResult };
  }
  /**
   * The Email/import + EmailSubmission/set request of the raw send paths.
   * An overQuota refusal is tried once more after making room - the import
   * exists by then, so it is submitted by id. Any other refusal takes the
   * import back out: nothing was sent, and it would otherwise stay in Drafts
   * (or in Sent, where it passes for a sent message). So does a submission
   * whose recipients were all refused (#1123): it throws
   * RecipientsRejectedError; the ones refused while others were taken come
   * back as `rejected`. Without `importCall`, `importCreationId` is the id of a
   * copy already on the server.
   */
  async #importAndSubmitRaw(
    importCall: Call | null,
    importCreationId: string,
    submissionAccountId: string,
    submissionSet: (emailId: string) => Record<string, unknown>,
    failureMessage: string,
  ): Promise<{ emailId?: string; submissionId?: string; sendAt?: string; rejected: RejectedRecipient[] }> {
    const firstSet = submissionSet(importCall ? `#${importCreationId}` : importCreationId);
    // A submitted temporary import is destroyed with it: no copy stays.
    const keepsCopy = !firstSet.onSuccessDestroyEmail;
    let response = await this.#submissionRequest([
      ...(importCall ? [importCall] : []),
      call('EmailSubmission/set', firstSet, '1'),
      deliveryStatusCall(submissionAccountId, 'raw-submit'),
    ], keepsCopy);
    const importedId = importCall
      ? response.methodResponses?.find(([name]) => name === 'Email/import')?.[1]?.created?.[importCreationId]?.id as string | undefined
      : importCreationId;
    if (importedId && submissionCreateError(response, 'raw-submit')?.type === 'overQuota') {
      await this.#makeRoomForSubmission(submissionAccountId);
      const retry = await this.#submissionRequest([
        call('EmailSubmission/set', submissionSet(importedId), '1'),
        deliveryStatusCall(submissionAccountId, 'raw-submit'),
      ], keepsCopy);
      response = {
        ...retry,
        methodResponses: [
          ...response.methodResponses.filter(([name]) => name === 'Email/import'),
          ...(retry.methodResponses ?? []),
        ],
      };
    }
    const statusReadBack = takeDeliveryStatus(response);
    response = statusReadBack.response;

    const { failure } = sendMethodErrors(response.methodResponses);
    if (failure) {
      await this.#discardUnsentCopy(importedId, this.c.accountId);
      throw jmapError(failure.description || `Failed: ${failure.type}`, failure);
    }
    let submissionId: string | undefined;
    let sendAt: string | undefined;
    for (const [methodName, result, callId] of response.methodResponses ?? []) {
      if (methodName === 'EmailSubmission/set' && callId !== '1') continue;
      // Only the refusals of this send's own import and submission count.
      const key = methodName === 'EmailSubmission/set' ? 'raw-submit' : methodName === 'Email/import' && importCall ? importCreationId : undefined;
      const firstErr = key ? (result as { notCreated?: Record<string, JmapErrorInfo> }).notCreated?.[key] : undefined;
      if (firstErr) {
        await this.#discardUnsentCopy(importedId, this.c.accountId);
        this.throwIfHoldTooLong(firstErr, submissionAccountId);
        if (methodName === 'EmailSubmission/set' && firstErr?.type === 'overQuota') {
          throw this.#submissionQuotaError(firstErr.description, submissionAccountId);
        }
        throw jmapError(firstErr?.description || firstErr?.type || failureMessage, firstErr);
      }
      if (methodName === 'EmailSubmission/set') {
        const created = (result as { created?: Record<string, { id?: string; sendAt?: string }> }).created?.['raw-submit'];
        submissionId = created?.id;
        sendAt = created?.sendAt;
      }
    }

    if (!submissionId) throw new SendUnconfirmedError(keepsCopy);

    // Every recipient refused: nothing was queued, but the import was filed
    // as sent (or, for a temporary one, already destroyed). Take it back
    // out and fail the send; the record can neither go out nor be cancelled.
    const { rejected, all: noneAccepted } = rejectedRecipients(statusReadBack.deliveryStatus);
    if (noneAccepted) {
      if (!firstSet.onSuccessDestroyEmail) await this.#discardUnsentCopy(importedId, this.c.accountId);
      if (submissionId && this.c.api.hasAccountCapability('urn:stalwart:jmap', submissionAccountId)) {
        await this.destroyEmailSubmissions([submissionId], submissionAccountId);
      }
      throw new RecipientsRejectedError(rejected);
    }
    return { emailId: importedId, submissionId, sendAt, rejected };
  }
  /**
   * Destroy the record of a submission sent without a hold, as sendEmail
   * does (see there): gated on Stalwart and on the request, never on the
   * undoStatus the create returned.
   */
  async #destroyImmediateSubmission(submissionId: string | undefined, accountId: string, delayedUntil?: string): Promise<void> {
    if (delayedUntil || !submissionId || !this.c.api.hasAccountCapability('urn:stalwart:jmap', accountId)) return;
    // After the message left: a failure here leaves a record, not a failed send.
    try {
      await this.destroyEmailSubmissions([submissionId], accountId);
    } catch (error) {
      debug.warn('email', 'Could not remove the submission record of a sent message:', error);
    }
  }
  /**
   * Whether the account has the server encrypt what is uploaded to it
   * (Stalwart's encryption at rest with "Encrypt new emails on upload").
   * Groups can lack settings or refuse access. A temporary failure must
   * leave the submission for the next prune.
   */
  async #encryptsUploads(accountId: string): Promise<boolean> {
    if (!this.c.api.hasAccountCapability('urn:stalwart:jmap', accountId)) return false;
    const response = await sendBatch(this.c.transport, [
      call('x:AccountSettings/get', { accountId, ids: ['singleton'] }),
    ], ['urn:ietf:params:jmap:core', 'urn:stalwart:jmap'], { networkOnly: true });
    const answer = answerFor(response, '0');
    const error = methodErrorOf(answer);
    if (error?.type === 'forbidden' || error?.type === 'unknownMethod') return false;
    const result = resultOf(answer, 'x:AccountSettings/get');
    if (!result) throw jmapError('Account settings unavailable', error);
    const setting = result.list?.[0]?.encryptionAtRest;
    return setting?.['@type'] === 'Enabled' && setting.encryptOnAppend === true;
  }
  /**
   * File the Sent copy of a message that went out at once (#fileSentCopies)
   * and drop its submission record (#destroyImmediateSubmission). Resolves
   * with the id of the copy in Sent: `emailId`, or the import that took its
   * place. A message that could not be looked at keeps its record, so that
   * the next prune files it. Never rejects: the message is out.
   */
  async #fileImmediateSend(submissionId: string | undefined, emailId: string, accountId: string, submissionAccountId = accountId, encryptsUploads?: boolean): Promise<string> {
    let keptId: string | undefined;
    try {
      keptId = (encryptsUploads ?? await this.#encryptsUploads(accountId))
        ? (await this.#fileSentCopies([emailId], accountId)).get(emailId)
        : emailId;
      if (!keptId) return emailId;
    } catch (error) {
      console.warn('[EmailSubmission] filing the Sent copy failed:', error);
      return emailId;
    }
    await this.#destroyImmediateSubmission(submissionId, submissionAccountId);
    return keptId;
  }
  /**
   * File the Sent copies of messages that went out (by id), of an account
   * that encrypts uploads. Stalwart leaves a draft as it is, and a message
   * moved to Sent too, so a message sent from here stayed readable in Sent.
   * The submission took the unencrypted message, so the recipients can read
   * it (#188); afterwards each message is imported once more from its blob,
   * which the server encrypts like a new one, and one copy stays
   * (sentCopyToKeep). A message still a draft, whose move to Sent failed, is
   * imported into Sent.
   *
   * A page can close between an import and the destroy after it, and another
   * device can file the same message at the same moment. Look up imports
   * by the original's filing keyword before and after the import. This
   * also works for raw mail without a Message-ID.
   *
   * Returns a map for completed originals, including ones already gone.
   * Missing entries need another prune. A failed request keeps the batch.
   */
  async #fileSentCopies(emailIds: string[], accountId: string): Promise<Map<string, string>> {
    return whileNoOtherPageFiles(accountId, async () => {
      // Another device can finish filing between the lookup and either
      // write. Start again from the server's copies if the mailbox changed.
      for (let attempt = 1; ; attempt++) {
        try {
          return await this.#fileSentCopiesNow(emailIds, accountId);
        } catch (error) {
          if (jmapErrorType(error) !== 'stateMismatch' || attempt >= 3) throw error;
        }
      }
    });
  }
  async #fileSentCopiesNow(emailIds: string[], accountId: string): Promise<Map<string, string>> {
    const kept = new Map<string, string>();
    const copyLookup = [
      call('Email/query', { accountId, filter: { operator: 'OR', conditions: emailIds.map(id => ({ hasKeyword: filingKeyword(id) })) } }, '2'),
      call('Email/get', { accountId, '#ids': { resultOf: '2', name: 'Email/query', path: '/ids' }, properties: SENT_COPY_PROPERTIES }, '3'),
    ];
    const readCopies = (response: JmapResponse): SentCopy[] => {
      const answer = answerFor(response, '3');
      const list = resultOf(answer, 'Email/get')?.list;
      if (!list) throw jmapError('Sent copy lookup failed', methodErrorOf(answer));
      return list as SentCopy[];
    };
    const found = await sendBatch(this.c.transport, [
      call('Email/get', { accountId, ids: emailIds, properties: [...SENT_COPY_PROPERTIES, 'blobId', 'receivedAt'] }),
      call('Mailbox/get', { accountId, properties: ['id', 'role'] }, '1'),
      ...copyLookup,
    ], undefined, { networkOnly: true });
    const got = resultOf(answerFor(found, '0'), 'Email/get');
    if (!got) throw jmapError('Email/get failed', methodErrorOf(answerFor(found, '0')));
    const sentMailboxId = ((resultOf(answerFor(found, '1'), 'Mailbox/get')?.list ?? []) as Mailbox[])
      .find((mailbox) => mailbox.role === 'sent')?.id;
    const before = readCopies(found);
    // A message gone is filed already, by another page.
    const sent = ((got.list ?? []) as Array<SentCopy & Pick<Email, 'blobId' | 'receivedAt'>>).map((email) => {
      const mailboxIds = !email.keywords?.[KEYWORD_DRAFT] ? email.mailboxIds : sentMailboxId ? { [sentMailboxId]: true } : undefined;
      if (!mailboxIds) throw new Error('Sent mailbox unavailable');
      const copies = otherCopiesOf(email, mailboxIds, before);
      return { email, mailboxIds, copies, filed: copies.some((copy) => copy.size !== email.size) };
    });

    // A blob can still be imported after the original is gone. Check the
    // Email state at both writes, before making a copy or removing any.
    let emailState = got.state;
    const toImport = sent.filter(({ filed }) => !filed);
    if (toImport.length > 0) {
      const imported = await sendBatch(this.c.transport, [call('Email/import', {
        accountId,
        ifInState: emailState,
        emails: Object.fromEntries(toImport.map(({ email, mailboxIds }, i) => [`sent${i}`, {
          blobId: email.blobId,
          mailboxIds,
          keywords: {
            ...Object.fromEntries(Object.entries(email.keywords ?? {}).filter(([keyword]) => keyword !== KEYWORD_DRAFT && !FILING_RETRIES.includes(keyword))),
            [filingKeyword(email.id)]: true,
          },
          receivedAt: email.receivedAt,
        }])),
      })], undefined, { networkOnly: true });
      const result = resultOf(answerFor(imported, '0'), 'Email/import');
      if (!result) throw jmapError('Email/import failed', methodErrorOf(answerFor(imported, '0')));
      emailState = result.newState;
      // Include any copies another device made meanwhile.
      const after = readCopies(await sendBatch(this.c.transport, copyLookup, undefined, { networkOnly: true }));
      toImport.forEach((item, i) => {
        const created = result.created?.[`sent${i}`] as SentCopy | undefined;
        if (!created) console.error(`[EmailSubmission] Sent copy of ${item.email.id} not imported:`, result.notCreated?.[`sent${i}`]);
        const others = otherCopiesOf(item.email, item.mailboxIds, after);
        item.copies = created ? [created, ...others.filter((other) => other.id !== created.id)] : others;
      });
    }

    const destroy = new Map<string, string>();
    const update: Record<string, Record<string, unknown>> = {};
    for (const { email, copies, mailboxIds } of sent) {
      const previous = FILING_RETRIES.findIndex(keyword => email.keywords?.[keyword]);
      const next = FILING_RETRIES[previous + 1];
      if (!copies.length && next) {
        update[email.id] = { [keywordPointer(next)]: true };
        if (previous >= 0) update[email.id][keywordPointer(FILING_RETRIES[previous])] = null;
        continue;
      }
      const keep = sentCopyToKeep(email, copies);
      kept.set(email.id, keep);
      if (keep === email.id && previous >= 0) {
        // Even a message whose move failed belongs in Sent once we give up.
        update[email.id] = { [keywordPointer(FILING_RETRIES[previous])]: null };
        if (email.keywords?.[KEYWORD_DRAFT]) {
          update[email.id].mailboxIds = mailboxIds;
          update[email.id][keywordPointer(KEYWORD_DRAFT)] = null;
        }
      }
      for (const copy of [email, ...copies]) if (copy.id !== keep) destroy.set(copy.id, email.id);
    }
    // A previous destroy may have removed the original but only some of
    // its imports. Keep one marked copy until all the others are gone.
    for (const id of got.notFound ?? []) {
      const [first, ...duplicates] = before
        .filter(copy => copy.keywords?.[filingKeyword(id)] && !copy.keywords[KEYWORD_DRAFT])
        .map(copy => copy.id).sort();
      kept.set(id, first ?? id);
      for (const duplicate of duplicates) destroy.set(duplicate, id);
    }
    if (destroy.size > 0) {
      const destroyed = await sendBatch(this.c.transport, [call('Email/set', { accountId, ifInState: emailState, destroy: [...destroy.keys()] })], undefined, { networkOnly: true });
      const answer = answerFor(destroyed, '0');
      // notFound: another device filing the same message destroyed it first.
      const result = resultOf(answer, 'Email/set');
      if (!result) throw jmapError('Sent copy removal failed', methodErrorOf(answer));
      const removed = new Set(result.destroyed ?? []);
      for (const [id, original] of destroy) {
        if (!removed.has(id) && result.notDestroyed?.[id]?.type !== 'notFound') {
          kept.delete(original);
          delete update[original];
        }
      }
    }
    // Until the originals are gone a retry must be able to find the imports.
    // Include a page that closed just after destroying the originals.
    for (const [original, copy] of kept) {
      if (copy !== original) update[copy] = { [keywordPointer(filingKeyword(original))]: null };
    }
    if (Object.keys(update).length) {
      const cleared = await sendBatch(this.c.transport, [call('Email/set', { accountId, update })], undefined, { networkOnly: true });
      const result = resultOf(answerFor(cleared, '0'), 'Email/set');
      if (!result) throw new Error('Could not update Sent filing keywords');
      for (const [original, copy] of kept) {
        if (update[copy] && !Object.hasOwn(result.updated ?? {}, copy)) kept.delete(original);
      }
    }
    return kept;
  }
  /**
   * File the Sent copies of the sends among records about to be destroyed
   * (#fileSentCopies): once a record is gone, nothing leads to its message.
   * That is a send that was held (the Undo window, a scheduled send), whose
   * message stays as onSuccessUpdateEmail moved it to Sent until it went:
   * Undo puts it back in Drafts, a reschedule submits it again. And a send at
   * once whose page closed before it filed the message. Resolves with the
   * records to keep for the next prune, whose messages could not be filed.
   */
  async #fileReleasedSends(records: SubmissionRecord[], accountId: string): Promise<Set<string>> {
    const keep = new Set<string>();
    const released = records.filter((record) => record.undoStatus === 'final' && record.emailId);
    if (released.length === 0) return keep;
    try {
      if (!await this.#encryptsUploads(accountId)) return keep;
    } catch {
      return new Set(released.map((record) => record.id));
    }
    const size = Math.min(SENT_FILING_BATCH, this.c.api.getMaxObjectsInGet(), this.c.api.getMaxObjectsInSet());
    for (const batch of batched(released, size)) {
      try {
        const filed = await this.#fileSentCopies([...new Set(batch.map((record) => record.emailId as string))], accountId);
        for (const record of batch) {
          if (!filed.has(record.emailId!)) keep.add(record.id);
        }
      } catch (error) {
        console.warn('[EmailSubmission] filing the Sent copies of sent messages failed:', error);
        for (const record of batch) keep.add(record.id);
      }
    }
    return keep;
  }
  /** Destroy records that can go, after filing the Sent copies of their messages (#fileReleasedSends). */
  async #destroyPrunableSubmissions(records: SubmissionRecord[], accountId: string): Promise<string[]> {
    const keep = await this.#fileReleasedSends(records, accountId);
    return this.destroyEmailSubmissions(records.filter((record) => !keep.has(record.id)).map((record) => record.id), accountId);
  }
  /**
   * After a short hold (the Undo window, "Send now") this page files the Sent
   * copy as soon as the message went, rather than at the next prune, and
   * drops the record as the prune would. A send undone in the meantime is
   * canceled and left alone. Longer holds, and a page that closes first, are
   * left to the prune.
   */
  #fileWhenReleased(submissionId: string | undefined, accountId: string, sendAt: string | undefined): void {
    if (!submissionId || !sendAt || !this.c.api.hasAccountCapability('urn:stalwart:jmap', accountId)) return;
    const wait = Date.parse(sendAt) - Date.now();
    if (!Number.isFinite(wait) || wait > RELEASE_FILING_MAX_HOLD_MS) return;
    const check = async (attempt: number) => {
      try {
        if (!await this.#encryptsUploads(accountId)) return;
        const response = await sendBatch(this.c.transport, [
          call('EmailSubmission/get', { accountId, ids: [submissionId], properties: ['id', 'emailId', 'sendAt', 'undoStatus'] }),
        ], undefined, { networkOnly: true });
        const record = this.#submissionGetList(response, '0').find((item) => item.id === submissionId);
        if (record?.undoStatus === 'pending' && attempt + 1 < RELEASE_FILING_CHECKS_MS.length) {
          setTimeout(() => void check(attempt + 1), RELEASE_FILING_CHECKS_MS[attempt + 1]);
          return;
        }
        if (record && prunableSubmissionIds([record], Date.now()).length > 0) await this.#destroyPrunableSubmissions([record], accountId);
      } catch (error) {
        debug.warn('email', 'Could not file the Sent copy of a released send:', error);
      }
    };
    setTimeout(() => void check(0), Math.max(wait, 0) + RELEASE_FILING_CHECKS_MS[0]);
  }
  async getScheduledEmails(limit = 50, position = 0, options?: { batch?: boolean }): Promise<{ emails: ScheduledEmail[]; hasMore: boolean; total: number; totalByAccount?: Record<string, number>; nextPosition: number }> {
    // Scheduled mail composed from a shared identity lives in the shared
    // account, so gate on *any* reachable submission account supporting
    // delayed send rather than only the primary one.
    const submissionAccountIds = this.#getSubmissionAccountIds()
      .filter(accountId => this.hasDelayedSend(accountId));
    if (submissionAccountIds.length === 0) {
      return { emails: [], hasMore: false, total: 0, nextPosition: position };
    }

    const now = Date.now();
    const pageSize = Math.max(limit, 50);
    const submissions: EmailSubmission[] = [];
    // Which account each submission came from — needed to fetch its Email from
    // the right account below, and to route later cancel/reschedule calls.
    // Keyed by the record: submission and email ids repeat across accounts.
    const accountBySubmission = new Map<EmailSubmission, string>();
    const primarySubmissionAccountId = this.getSubmissionAccountId();

    for (const submissionAccountId of submissionAccountIds) {
      let rawPosition = 0;
      let rawTotal = 0;

      try {
        do {
          // `total` only comes back with calculateTotal. Without it the loop
          // stopped after the first page, and since the query lists records
          // oldest sendAt first, mail scheduled furthest ahead dropped off the
          // list once the three-day window held more than a page of records.
          let ids: string[];
          let submissionList: EmailSubmission[] | undefined;
          if (options?.batch) {
            const resp = await sendBatch(this.c.transport, [
              call('EmailSubmission/query', {
                accountId: submissionAccountId,
                limit: pageSize,
                position: rawPosition,
                calculateTotal: true,
              }, '0'),
              call('EmailSubmission/get', {
                accountId: submissionAccountId,
                '#ids': { resultOf: '0', name: 'EmailSubmission/query', path: '/ids' },
                properties: ['id', 'emailId', 'identityId', 'threadId', 'sendAt', 'undoStatus', 'deliveryStatus'],
              }, '1'),
            ]);
            const [qMethod, qResult] = answerAt(resp, 0) ?? [];
            const query = qMethod === 'EmailSubmission/query'
              ? (qResult as { ids?: string[]; total?: number })
              : undefined;
            ids = query?.ids ?? [];
            rawTotal = query?.total ?? rawPosition + ids.length;
            if (ids.length === 0) break;
            const [gMethod, gResult] = answerAt(resp, 1) ?? [];
            if (gMethod === 'EmailSubmission/get') {
              submissionList = ((gResult as { list?: EmailSubmission[] })?.list) ?? [];
            } else {
              const subResp = await invoke(this.c.transport,
                call('EmailSubmission/get', {
                  accountId: submissionAccountId,
                  ids,
                  properties: ['id', 'emailId', 'identityId', 'threadId', 'sendAt', 'undoStatus', 'deliveryStatus'],
                }),
                { onError: 'empty', empty: undefined },
              );
              submissionList = (subResp?.list ?? []) as EmailSubmission[];
            }
          } else {
            const query = await invoke(this.c.transport,
              call('EmailSubmission/query', {
                accountId: submissionAccountId,
                limit: pageSize,
                position: rawPosition,
                calculateTotal: true,
              }),
              { onError: 'empty', empty: undefined },
            );
            ids = query?.ids ?? [];
            rawTotal = query?.total ?? rawPosition + ids.length;
            if (ids.length === 0) break;

            const submissionResponse = await invoke(this.c.transport,
              call('EmailSubmission/get', {
                accountId: submissionAccountId,
                ids,
                properties: ['id', 'emailId', 'identityId', 'threadId', 'sendAt', 'undoStatus', 'deliveryStatus'],
              }),
              { onError: 'empty', empty: undefined },
            );
            submissionList = (submissionResponse?.list ?? []) as EmailSubmission[];
          }

          const pending = submissionList
            .filter(submission => {
              if (submission.undoStatus !== 'pending' || !submission.sendAt) return false;
              const sendAtTime = new Date(submission.sendAt).getTime();
              return Number.isFinite(sendAtTime) && sendAtTime > now;
            });
          for (const submission of pending) accountBySubmission.set(submission, submissionAccountId);
          submissions.push(...pending);

          rawPosition += ids.length;
        } while (rawPosition < rawTotal);
      } catch (error) {
        // A shared account that cannot answer (revoked access, server-side
        // error) must not take the user's own scheduled mail down with it;
        // the primary account's failure still surfaces as before.
        if (submissionAccountId === primarySubmissionAccountId) throw error;
        console.error(`[getScheduledEmails] shared account ${submissionAccountId} failed:`, error);
      }
    }

    submissions.sort((a, b) => new Date(a.sendAt || '').getTime() - new Date(b.sendAt || '').getTime());
    const total = submissions.length;
    // Per-account totals over ALL pending submissions, not just the page below,
    // so a shared account's badge stays correct past the first page.
    const totalByAccount: Record<string, number> = {};
    for (const submission of submissions) {
      const accountId = accountBySubmission.get(submission);
      if (accountId) totalByAccount[accountId] = (totalByAccount[accountId] ?? 0) + 1;
    }
    const pageSubmissions = submissions.slice(position, position + limit);
    const nextPosition = position + pageSubmissions.length;

    if (pageSubmissions.length === 0) {
      return { emails: [], hasMore: false, total, totalByAccount, nextPosition };
    }

    // The submission's Email lives in the same account as the submission, so a
    // shared-account scheduled message must be fetched from there — asking the
    // primary account returns nothing and the row would be dropped below.
    const emailIdsByAccount = new Map<string, string[]>();
    for (const submission of pageSubmissions) {
      const accountId = accountBySubmission.get(submission) ?? this.c.accountId;
      const bucket = emailIdsByAccount.get(accountId);
      if (bucket) bucket.push(submission.emailId);
      else emailIdsByAccount.set(accountId, [submission.emailId]);
    }

    const emailsByAccount = new Map<string, Map<string, Email>>();
    for (const [accountId, ids] of emailIdsByAccount) {
      const emailResponse = await invoke(this.c.transport,
        call('Email/get', {
          accountId,
          ids,
          properties: [
            'id', 'threadId', 'mailboxIds', 'keywords', 'size', 'receivedAt', 'from', 'to', 'cc', 'bcc', 'replyTo',
            'subject', 'preview', 'textBody', 'htmlBody', 'bodyValues', 'attachments', 'hasAttachment', 'sentAt',
            'messageId', 'inReplyTo', 'references', 'headers', 'blobId', 'bodyStructure',
          ],
          fetchTextBodyValues: true,
          fetchHTMLBodyValues: true,
          fetchAllBodyValues: true,
          maxBodyValueBytes: 256000,
        }),
        { onError: 'empty', empty: undefined },
      );
      const fetchedEmails = (emailResponse?.list ?? []) as Email[];
      await this.c.refetchTruncatedBodyValues(fetchedEmails, accountId);
      for (const email of fetchedEmails) addBodyMediaToAttachments(email);
      emailsByAccount.set(accountId, new Map(fetchedEmails.map(email => [email.id, email])));
    }
    const emails = pageSubmissions
      .map((submission): ScheduledEmail | null => {
        const accountId = accountBySubmission.get(submission) ?? this.c.accountId;
        const email = emailsByAccount.get(accountId)?.get(submission.emailId);
        if (!email || !submission.sendAt) return null;
        return {
          ...email,
          // A group or shared account's row is stamped with its account, as in
          // the merged views: it is read from there, and its message and
          // thread ids repeat in the own account.
          ...(accountId !== this.c.accountId ? { sourceAccountId: accountId } : {}),
          threadId: submission.threadId || email.threadId,
          scheduledSendAt: submission.sendAt,
          emailSubmissionId: submission.id,
          scheduledIdentityId: submission.identityId,
          scheduledUndoStatus: submission.undoStatus,
          scheduledDeliveryStatus: submission.deliveryStatus,
          scheduledAccountId: accountBySubmission.get(submission),
          isScheduled: true,
          isSmimeScheduled: isSmimeEmail(email),
        };
      })
      .filter((email): email is ScheduledEmail => email !== null)
      .sort((a, b) => new Date(a.scheduledSendAt).getTime() - new Date(b.scheduledSendAt).getTime());

    return { emails, hasMore: nextPosition < total, total, totalByAccount, nextPosition };
  }
  async cancelEmailSubmission(submissionId: string, accountId?: string): Promise<void> {
    // A submission created from a shared identity belongs to the shared
    // account; cancelling it through the primary account answers `notFound`
    // and the message would still go out. See #874.
    const submissionAccountId = accountId ?? await this.#resolveSubmissionAccountId(submissionId);
    const result = await invoke(this.c.transport,
      call('EmailSubmission/set', {
        accountId: submissionAccountId,
        update: { [submissionId]: { undoStatus: 'canceled' } },
      }),
      { onError: 'throw', message: "Failed to cancel scheduled send", serverReason: true, jmap: true },
    );
    const error = result?.notUpdated?.[submissionId];
    if (error) {
      throw jmapError(error.description || error.type || 'Failed to cancel scheduled send', error);
    }
    // The canceled record is dead weight against the submission limit.
    // Destroyed in a request of its own, and only once the cancel is
    // confirmed: had the two gone together and the cancel failed, the mail
    // would still be queued with no record left to cancel it through.
    if (!Object.hasOwn(result?.updated ?? {}, submissionId)) {
      throw new Error('Failed to cancel scheduled send: no response');
    }
    await this.destroyEmailSubmissions([submissionId], submissionAccountId);
  }
  async rescheduleEmailSubmission(submissionId: string, emailId: string, identityId: string, delayedUntil: string, accountId?: string): Promise<SendEmailResult> {
    // Keep the replacement in the same account as the original: a shared
    // submission rescheduled through the primary account would be recreated
    // in the wrong account (and the original left running). See #874.
    const submissionAccountId = accountId ?? await this.#resolveSubmissionAccountId(submissionId);
    const holdForSeconds = await this.#validateDelayedUntil(delayedUntil, submissionAccountId);
    const holdUntil = Date.now() + holdForSeconds() * 1000;
    const mailboxes = await this.c.api.getMailboxes(submissionAccountId);
    const draftsMailbox = mailboxes.find(mb => mb.role === 'drafts');
    const sentMailbox = mailboxes.find(mb => mb.role === 'sent');
    const originalResult = await this.#getEmailSubmissionForReschedule(submissionId, submissionAccountId);
    if (originalResult?.notFound?.includes(submissionId)) throw new NoLongerScheduledError(false);
    const original = originalResult?.list?.[0];
    // Once cancelled, the only way back is to submit the same envelope with
    // the time left on its hold. Headers may omit recipients (Bcc).
    const originalTime = Date.parse(original?.sendAt ?? '');
    if (Number.isFinite(originalTime) && originalTime <= Date.now()) {
      const status = await this.#getSubmissionStatus(submissionId, submissionAccountId).catch(() => undefined);
      if (status === 'final' || status === 'canceled') throw new NoLongerScheduledError(status === 'final');
      throw new RescheduleReadError();
    }
    const existingEnvelope = original?.envelope;
    const envelopeRecipients = existingEnvelope?.rcptTo;
    if (!original || !Number.isFinite(originalTime) || !envelopeRecipients?.length
      || envelopeRecipients.some(recipient => !recipient.email)) {
      throw new RescheduleReadError();
    }
    // The original's identity is one of the submission account's. The caller's
    // may be the composer's, from the login's own account: for a group
    // identity's message that id names nothing in the group account, or
    // another identity.
    const submissionIdentityId = original.identityId || identityId;
    // The identity and the Email live beside the submission, so look both up in
    // the owning account. getIdentities() only knows the primary account's
    // identities; a shared identity missing there would silently put the login
    // user's own address into MAIL FROM of the replacement.
    let identity: Identity | undefined;
    try {
      const identityResponse = await invoke(this.c.transport,
        call('Identity/get', { accountId: submissionAccountId, ids: [submissionIdentityId], properties: ['id', 'email'] }),
        { onError: 'empty', empty: undefined },
      );
      identity = ((identityResponse?.list ?? []) as Identity[])
        .find(item => item.id === submissionIdentityId);
    } catch (error) {
      console.error('Failed to get identity for reschedule:', error);
    }
    const fromEmail = existingEnvelope?.mailFrom?.email || identity?.email || this.c.username;

    type Created = { id: string; sendAt?: string; deliveryStatus?: Record<string, DeliveryStatus> };
    // A server can apply the write and lose only its answer. Query the owner,
    // and check the returned email too (some servers ignore filters). The
    // replacement may be pending or, after "Send now" (held for a second),
    // gone out already. Null: the server answered and has none. A read that
    // fails or doesn't add up leaves it open.
    const readReplacement = async (): Promise<Created | null> => {
      const response = await sendBatch(this.c.transport, [
        call('EmailSubmission/query', { accountId: submissionAccountId, filter: { emailIds: [emailId] }, calculateTotal: true }),
        call('EmailSubmission/get', {
          accountId: submissionAccountId,
          '#ids': { resultOf: '0', name: 'EmailSubmission/query', path: '/ids' },
          properties: ['id', 'emailId', 'identityId', 'sendAt', 'undoStatus', 'deliveryStatus'],
        }, '1'),
      ], undefined, { networkOnly: true }).catch(() => undefined);
      const query = resultOf(answerFor(response, '0'), 'EmailSubmission/query');
      const list = resultOf(answerFor(response, '1'), 'EmailSubmission/get')?.list as EmailSubmission[] | undefined;
      if (!query?.ids || !list || query.ids.length !== list.length || (query.total != null && query.total !== list.length)
        || list.some(item => !query.ids.includes(item.id))) throw new SendUnconfirmedError();
      const matches = list.filter(item => item.id && item.id !== submissionId && item.emailId === emailId
        && item.identityId === submissionIdentityId && (item.undoStatus === 'pending' || item.undoStatus === 'final') && item.sendAt);
      if (matches.length === 0) return null;
      if (matches.length !== 1) throw new SendUnconfirmedError();
      return { ...matches[0], sendAt: matches[0].sendAt ?? undefined };
    };
    // `requestFailed`: the connection failed, not just the answer's content.
    // A slow server may still be working on that request when the first read
    // arrives, so "none" is believed only when a second read agrees.
    const lostAnswer = async (requestFailed: boolean): Promise<Created> => {
      let found = await readReplacement();
      if (!found && requestFailed) {
        await new Promise(resolve => setTimeout(resolve, REPLACEMENT_REREAD_MS));
        found = await readReplacement();
      }
      if (!found) throw new ReplacementAbsentError();
      return found;
    };
    // `until`: when the submission goes out (ms). Never omitted: a reschedule
    // or its recovery must never fall back to an immediate send.
    const createSubmission = async (until: number, opts?: { abortIfPast?: boolean }): Promise<Created> => {
      // HOLDFOR counts from when the server takes the request, so a retry
      // after making room takes the time spent off it.
      const send = async () => {
        if (opts?.abortIfPast && until <= Date.now()) {
          throw new Error('Original scheduled send time has passed');
        }
        const holdFor = Math.max(1, Math.ceil((until - Date.now()) / 1000));
        const envelope = rescheduledEnvelope(fromEmail, holdFor, existingEnvelope, envelopeRecipients);
        return sendBatch(this.c.transport, [
          call('EmailSubmission/set', {
            accountId: submissionAccountId,
            create: { replacement: { emailId, identityId: submissionIdentityId, ...(envelope ? { envelope } : {}) } },
            ...(draftsMailbox && sentMailbox ? {
              onSuccessUpdateEmail: {
                '#replacement': {
                  ...mailboxIdsReplacement(sentMailbox.id),
                  [keywordPointer(KEYWORD_DRAFT)]: null,
                },
              },
            } : {}),
          }),
          deliveryStatusCall(submissionAccountId, 'replacement'),
        ]);
      };
      // A request refused before it ran made nothing: a plain failure, so the
      // original is put back. Any other failure may have made the replacement.
      const answerOrLost = (error: unknown) => {
        if (requestNeverRan(error)) throw error;
        return undefined;
      };
      let response = await send().catch(answerOrLost);
      if (!response) return lostAnswer(true);
      if (resultOf(answerFor(response, '0'), 'EmailSubmission/set')?.notCreated?.replacement?.type === 'overQuota') {
        await this.#makeRoomForSubmission(submissionAccountId);
        response = await send().catch(answerOrLost);
        if (!response) return lostAnswer(true);
      }
      const statusReadBack = takeDeliveryStatus(response);
      // Only the submission call counts: the implied Email/set from
      // onSuccessUpdateEmail can fail while the submission was created.
      const answer = answerFor(statusReadBack.response, '0');
      const methodError = methodErrorOf(answer);
      if (methodError) {
        throw jmapError(methodError.description || methodError.type || 'Failed to reschedule email', methodError);
      }
      const result = resultOf(answer, 'EmailSubmission/set');
      const createError = result?.notCreated?.replacement;
      if (createError) {
        if (createError.type === 'overQuota') throw this.#submissionQuotaError(createError.description, submissionAccountId);
        this.throwIfHoldTooLong(createError, submissionAccountId);
        throw jmapError(createError.description || createError.type || 'Failed to reschedule email', createError);
      }
      const id = result?.created?.replacement?.id;
      if (!id) return lostAnswer(false);
      return { id, sendAt: result?.created?.replacement?.sendAt, deliveryStatus: statusReadBack.deliveryStatus };
    };

    // Cancel first. Some servers allow only one active submission per Email
    // and reject a second create for the same emailId, and servers that undo
    // onSuccessUpdateEmail on cancel would pull the message back to Drafts if
    // the original were canceled after the replacement existed (#1308).
    // If this fails, nothing has changed and the original still goes out -
    // unless it went out already ("Send now" of a message due any moment).
    try {
      await this.cancelEmailSubmission(submissionId, submissionAccountId);
    } catch (error) {
      const status = await this.#getSubmissionStatus(submissionId, submissionAccountId).catch(() => undefined);
      if (status === 'final' || status === 'canceled') throw new NoLongerScheduledError(status === 'final');
      throw error;
    }

    // A submission that took no recipient goes nowhere; its record only
    // counts against the limit.
    const withdrawIfDead = async (created: Created): Promise<RejectedRecipient[] | null> => {
      const delivery = rejectedRecipients(created.deliveryStatus);
      if (!delivery.all) return null;
      if (this.c.api.hasAccountCapability('urn:stalwart:jmap', submissionAccountId)) {
        await this.destroyEmailSubmissions([created.id], submissionAccountId);
      }
      return delivery.rejected;
    };

    let replacement: Created;
    try {
      replacement = await createSubmission(holdUntil);
      // The recipients are checked again for the replacement, and a throttle
      // used up since the original was taken can refuse some or all of them.
      // When it took nobody the reschedule counts as failed; when it took
      // some, the caller names the refused ones.
      const refused = await withdrawIfDead(replacement);
      if (refused) throw new RecipientsRejectedError(refused);
    } catch (error) {
      if (error instanceof SendUnconfirmedError) throw error;
      const message = error instanceof Error ? error.message : 'Failed to reschedule email';
      // Put the original back at its old time. HOLDFOR with the seconds that
      // are left, not HOLDUNTIL: servers disagree on the HOLDUNTIL value format
      // (RFC 3339 vs Unix seconds), every FUTURERELEASE server takes HOLDFOR.
      // Not after a replacement whose answer was lost: that the server shows
      // none does not prove the request will never land, and a restore next to
      // it would send the message twice.
      let restored: Created | undefined;
      if (!(error instanceof ReplacementAbsentError) && originalTime > Date.now()) {
        try {
          restored = await createSubmission(originalTime, { abortIfPast: true });
        } catch (restoreError) {
          if (restoreError instanceof SendUnconfirmedError) throw restoreError;
          console.error('Failed to restore the original scheduled send after reschedule failure:', restoreError);
        }
      }
      if (restored && !(await withdrawIfDead(restored).catch(() => null))) {
        throw new RescheduleRestoredError(message, restored.id, restored.sendAt || original.sendAt, error);
      }
      // Neither went through: the message is not scheduled any more. Make sure
      // it sits in Drafts rather than in Sent looking like it went out.
      let inDrafts = false;
      if (draftsMailbox) {
        try {
          await this.restoreEmailToDraft(emailId, draftsMailbox.id, sentMailbox?.id, submissionAccountId);
          inDrafts = true;
        } catch (draftError) {
          console.error('Failed to move the message back to Drafts after reschedule failure:', draftError);
        }
      }
      throw new RescheduleDroppedError(message, inDrafts, error);
    }
    const rejected = rejectedRecipients(replacement.deliveryStatus).rejected;
    const finalSendAt = replacement.sendAt || await this.#getEmailSubmissionSendAt(replacement.id, submissionAccountId);
    this.#fileWhenReleased(replacement.id, submissionAccountId, finalSendAt);
    return {
      scheduled: true, emailId, emailSubmissionId: replacement.id, sendAt: finalSendAt,
      ...(rejected.length > 0 ? { rejectedRecipients: rejected } : {}),
    };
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
  async restoreEmailToDraft(emailId: string, draftMailboxId: string, _sentMailboxId?: string, accountId?: string): Promise<void> {
    const update: Record<string, unknown> = {
      ...mailboxIdsReplacement(draftMailboxId),
      [keywordPointer(KEYWORD_DRAFT)]: true,
      [keywordPointer(KEYWORD_SEEN)]: true,
    };
    const result = await invoke(this.c.transport,
      call('Email/set', {
        accountId: accountId || this.c.accountId,
        update: { [emailId]: update },
      }),
      { onError: 'throw', message: "Failed to restore email to drafts", serverReason: true, jmap: true },
    );
    const error = result?.notUpdated?.[emailId];
    if (error) {
      throw jmapSetError(error.description || error.type || 'Failed to restore email to drafts', error);
    }
    if (!Object.hasOwn(result?.updated ?? {}, emailId)) {
      throw new Error('Failed to restore email to drafts: no response');
    }
  }
  // ── EmailSubmission records ───────────────────────────────────────
  // Every send leaves an EmailSubmission record behind. Stalwart 1.0 counts
  // all of them, whatever their status or age, against a per-account limit
  // (`maxSubmissions`, 500 by default) and its own purge of old records never
  // runs, so an account that never removes them stops sending for good.
  // Destroying a record only removes the record - on Stalwart it neither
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
  async destroyEmailSubmissions(ids: string[], accountId?: string): Promise<string[]> {
    const submissionAccountId = accountId ?? this.getSubmissionAccountId();
    const destroyed: string[] = [];
    for (const batch of batched([...new Set(ids)], this.c.api.getMaxObjectsInSet())) {
      try {
        const response = await sendBatch(this.c.transport, [submissionDestroyCall(batch, submissionAccountId, '0')]);
        destroyed.push(...readSubmissionDestroy(response, '0'));
      } catch (error) {
        console.warn('[EmailSubmission] destroy failed:', error);
      }
    }
    return destroyed;
  }
  /**
   * Destroy, in every submission account, the records that can no longer be
   * cancelled: canceled ones, and final ones whose sendAt has passed (see
   * prunableSubmissionIds). That includes other clients' and other group
   * members' records - the limit is per account. EmailSubmission/query only
   * sees records whose sendAt is at most three days back, so older ones are
   * left to makeRoomForSubmission. On Stalwart the Sent copy of a delivered
   * record's message is filed before the record goes (#fileReleasedSends).
   *
   * Runs at most once per account every ten minutes unless `force` is set.
   * Resolves with the number of records destroyed; never rejects.
   */
  async pruneEmailSubmissions(options: { force?: boolean } = {}): Promise<number> {
    let destroyed = 0;
    for (const accountId of this.#getSubmissionAccountIds()) {
      destroyed += await this.#pruneSubmissionAccount(accountId, options.force ?? false);
    }
    return destroyed;
  }
  async #pruneSubmissionAccount(accountId: string, force: boolean): Promise<number> {
    const now = Date.now();
    const lastRun = this.submissionPrunedAt.get(accountId);
    if (!force && lastRun !== undefined && now - lastRun < SUBMISSION_PRUNE_INTERVAL_MS) return 0;
    this.submissionPrunedAt.set(accountId, now);
    try {
      const prunable = await this.#findPrunableSubmissions(accountId, now);
      if (prunable.length === 0) return 0;
      return (await this.#destroyPrunableSubmissions(prunable, accountId)).length;
    } catch (error) {
      // An account that lists the submission capability may still refuse its
      // records ("You are not an owner of account ...", Stalwart 0.16 for an
      // account that shared only an address book or a calendar). Nothing of
      // this login's is there, so the account is left alone for the rest of
      // the session.
      if (jmapErrorType(error) === 'forbidden' && accountId !== this.getSubmissionAccountId()) {
        this.refusedSubmissionAccounts.add(accountId);
        debug.log('email', `[EmailSubmission] ${accountId} refuses this login's submissions; not asking again`);
        return 0;
      }
      console.warn(`[EmailSubmission] pruning ${accountId} failed:`, error);
      return 0;
    }
  }
  /**
   * Page through the records the query can see that might go - past sendAt
   * or canceled, a superset either way - and let EmailSubmission/get decide.
   */
  async #findPrunableSubmissions(accountId: string, now: number): Promise<SubmissionRecord[]> {
    const pageSize = Math.min(500, this.c.api.getMaxObjectsInGet());
    const before = utcDate(new Date(now));
    const prunable: SubmissionRecord[] = [];
    let position = 0;
    for (let page = 0; page < SUBMISSION_SCAN_MAX_PAGES; page++) {
      const response = await sendBatch(this.c.transport, [
        call('EmailSubmission/query', {
          accountId,
          filter: { operator: 'OR', conditions: [{ before }, { undoStatus: 'canceled' }] },
          position,
          limit: pageSize,
          calculateTotal: true,
        }),
        call('EmailSubmission/get', {
          accountId,
          '#ids': { resultOf: '0', name: 'EmailSubmission/query', path: '/ids' },
          properties: ['id', 'emailId', 'sendAt', 'undoStatus'],
        }, '1'),
      ]);
      assertQuerySucceeded(response, 'EmailSubmission/query');
      const query = answerAt(response)?.[1] as { ids?: string[]; total?: number };
      const ids = query.ids ?? [];
      const list = this.#submissionGetList(response, '1');
      const goes = new Set(prunableSubmissionIds(list, now));
      prunable.push(...list.filter((record) => goes.has(record.id)));
      position += ids.length;
      const done = typeof query.total === 'number' ? position >= query.total : ids.length < pageSize;
      if (ids.length === 0 || done) break;
    }
    return prunable;
  }
  /** The list of an EmailSubmission/get response; throws when the get failed. */
  #submissionGetList(response: JmapResponse, callId: string): SubmissionRecord[] {
    const [name, result] = answerFor(response, callId) ?? [];
    if (name !== 'EmailSubmission/get') {
      throw jmapError(`EmailSubmission/get failed: ${result?.description || result?.type || 'unknown error'}`, result);
    }
    return (result?.list ?? []) as SubmissionRecord[];
  }
  /**
   * The undoStatus EmailSubmission/get reports for a submission now, which
   * Stalwart works out from its queue; undefined once the record is gone.
   * Throws when the get fails.
   */
  async #getSubmissionStatus(submissionId: string, accountId: string): Promise<EmailSubmission['undoStatus'] | undefined> {
    const response = await sendBatch(this.c.transport, [
      call('EmailSubmission/get', { accountId, ids: [submissionId], properties: ['id', 'undoStatus'] }),
    ]);
    return this.#submissionGetList(response, '0').find((submission) => submission.id === submissionId)?.undoStatus;
  }
  /**
   * Make room after an EmailSubmission/set create came back overQuota. Prunes
   * the account at once; when that frees nothing, the records taking up the
   * room are older than the query can see (sendAt more than three days back).
   * On Stalwart their ids are still in the change log (the last 10,000
   * changes by default), and get and destroy by id work at any age, so they
   * are found there and pruned by the same rules. Never rejects: the caller
   * retries the create either way, since another tab may have made room in
   * the meantime.
   *
   * At a full quota every attempt ends up here - each send, reschedule and
   * automatic read receipt. When a search found nothing that can go, it is
   * not repeated for automatic read receipts for a few minutes: what is left
   * is pending or out of reach, and looking again right away would cost the
   * prune, the change-log walk and the gets once more for the same answer.
   * A send the user starts always looks again: pending records - scheduled
   * mail, undo-send holds - can go once their message is out, and until the
   * next search every send would fail with "ask your administrator".
   */
  async #makeRoomForSubmission(accountId: string, options: { automatic?: boolean } = {}): Promise<void> {
    const recheckAt = this.submissionRoomRecheckAt.get(accountId);
    if (options.automatic && recheckAt !== undefined && Date.now() < recheckAt) return;
    const now = Date.now();
    this.submissionPrunedAt.set(accountId, now);
    let found = 0;
    let freed = 0;
    let complete = true;
    const prune = async (lookUp: () => Promise<SubmissionRecord[]>, what: string) => {
      try {
        const prunable = await lookUp();
        found += prunable.length;
        if (prunable.length > 0) freed += (await this.#destroyPrunableSubmissions(prunable, accountId)).length;
      } catch (error) {
        complete = false;
        console.warn(`[EmailSubmission] looking up ${what} of ${accountId} failed:`, error);
      }
    };
    await prune(() => this.#findPrunableSubmissions(accountId, now), 'recent submissions');
    if (freed === 0 && this.c.api.hasAccountCapability('urn:stalwart:jmap', accountId)) {
      await prune(() => this.#findOlderPrunableSubmissions(accountId), 'older submissions');
    }
    // A failed lookup proves nothing, so only an answer of "nothing" counts.
    if (complete && found === 0) this.submissionRoomRecheckAt.set(accountId, Date.now() + SUBMISSION_ROOM_RECHECK_MS);
    else this.submissionRoomRecheckAt.delete(accountId);
  }
  /** The records in the account's change log that can go (see submissionIdsFromChangeLog). */
  async #findOlderPrunableSubmissions(accountId: string): Promise<SubmissionRecord[]> {
    const ids = await this.#submissionIdsFromChangeLog(accountId);
    const now = Date.now();
    const prunable: SubmissionRecord[] = [];
    for (const batch of batched(ids, Math.min(500, this.c.api.getMaxObjectsInGet()))) {
      const response = await sendBatch(this.c.transport, [
        call('EmailSubmission/get', { accountId, ids: batch, properties: ['id', 'emailId', 'sendAt', 'undoStatus'] }),
      ]);
      const list = this.#submissionGetList(response, '0');
      const goes = new Set(prunableSubmissionIds(list, now));
      prunable.push(...list.filter((record) => goes.has(record.id)));
    }
    return prunable;
  }
  /**
   * Every submission id still in the account's change log. Stalwart reads
   * sinceState "n" as its initial state and answers with the whole log, with
   * a record created and destroyed within it left out.
   */
  async #submissionIdsFromChangeLog(accountId: string): Promise<string[]> {
    const ids = new Set<string>();
    let sinceState = 'n';
    for (let page = 0; page < SUBMISSION_SCAN_MAX_PAGES; page++) {
      const result = await submissions.emailSubmissionChanges(this.c.transport, accountId, sinceState, { onError: 'fail', what: 'EmailSubmission/changes' });
      for (const id of [...(result.created ?? []), ...(result.updated ?? [])]) ids.add(id);
      for (const id of result.destroyed ?? []) ids.delete(id);
      if (!result.hasMoreChanges || !result.newState || result.newState === sinceState) break;
      sinceState = result.newState;
    }
    return [...ids];
  }
  /**
   * Destroy the message a send created for a submission that then failed:
   * sendEmail's Drafts copy, an imported read receipt or raw message. Nothing
   * was sent, and leaving it would make it look sent (in Sent) or pile up one
   * duplicate per attempt (in Drafts). Best effort: the send error is what
   * the caller reports.
   */
  async #discardUnsentCopy(emailId: string | undefined, accountId: string): Promise<void> {
    if (!emailId) return;
    try {
      await this.c.api.deleteEmail(emailId, accountId);
    } catch (error) {
      console.warn('[EmailSubmission] could not remove the unsent message:', error);
    }
  }
  /**
   * The error for a submission create the account refused with overQuota,
   * noting whether the account is on Stalwart: its limit is the count of
   * submission records, which only an administrator can raise once the
   * prune freed nothing.
   */
  #submissionQuotaError(description: string | undefined, accountId: string): SubmissionQuotaError {
    return new SubmissionQuotaError(description, this.c.api.hasAccountCapability('urn:stalwart:jmap', accountId));
  }
}
