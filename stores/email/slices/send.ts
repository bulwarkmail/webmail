import { undoDelaySeconds } from "@/lib/outgoing/undo-delay";
import { SendUnconfirmedError } from "@/lib/jmap/email-submission";
import { countsWithEarlierHold, type HeldSendCounts } from "@/lib/held-send";
import { sendingLogin } from "@/lib/outgoing/held-registry";
import { useAuthStore } from "@/stores/auth-store";
import { getOutboxHooks } from "@/lib/offline/outbox-hooks";
import type { EmailStore, StoreGet, StoreSet } from "@/stores/email/types";

function scheduledByUser(delayedUntil: string | undefined) {
  return !!delayedUntil && undoDelaySeconds(delayedUntil) === undefined;
}

export function createSendSlice(set: StoreSet, get: StoreGet): Pick<EmailStore, 'sendEmail' | 'sendRawEmail'> {
  return {
    sendEmail: async (client, to, subject, body, cc, bcc, identityId, fromEmail, draftId, fromName, htmlBody, attachments, inReplyTo, references, delayedUntil, envelopeMailFrom, options) => {
      // Offline (#523): everything up to here ran at Send (checks, label,
      // signature, plugin checks); the finished send waits in the outbox.
      const outbox = options?.outbox ? getOutboxHooks() : null;
      const queueArgs = () => [to, subject, body, cc, bcc, identityId, fromEmail, draftId, fromName, htmlBody, attachments, inReplyTo, references, delayedUntil, envelopeMailFrom, options];
      if (outbox?.shouldQueue(client)) return outbox.queueEmail(client, queueArgs());
      // Not isLoading: that is the message list's own, and a send put the list
      // under "Loading emails…" until the message was out.
      set({ error: null });
      try {
        // What Sent and Scheduled counted before: a send in its Undo window
        // doesn't count yet (mail-p2-8).
        // With another send still in its window, from before that one.
        const authState = useAuthStore.getState();
        const isActiveClient = authState.client === client;
        const clientAccountId = isActiveClient ? client.getAccountId?.() : undefined;
        const ownMailboxes = isActiveClient ? get().mailboxes.filter((mb) => !mb.isShared) : [];
        const ownSent = ownMailboxes.find((mb) => mb.role === 'sent');
        const ownDrafts = ownMailboxes.find((mb) => mb.role === 'drafts');
        const countsBefore: HeldSendCounts = countsWithEarlierHold({
          sent: ownSent?.totalEmails,
          scheduled: get().scheduledTotal,
        }, get().pendingUndoSend);
        // Files attached while offline are uploaded now that the server answers.
        const sendAttachments = attachments && getOutboxHooks() ? await getOutboxHooks()!.resolveHeldAttachments(client, attachments) : attachments;
        const sendOptions = clientAccountId && (ownSent && ownDrafts || authState.identities.length > 0)
          ? {
              ...options,
              ...(ownSent && ownDrafts && !options?.resolvedMailboxes
                ? { resolvedMailboxes: { accountId: clientAccountId, sentId: ownSent.id, draftsId: ownDrafts.id } }
                : {}),
              ...(authState.identities.length > 0 && !options?.resolvedIdentities
                ? { resolvedIdentities: { accountId: clientAccountId, list: authState.identities } }
                : {}),
            }
          : options;
        const picked = scheduledByUser(delayedUntil);
        const result = await client.sendEmail(to, subject, body, cc, bcc, identityId, fromEmail, draftId, fromName, htmlBody, sendAttachments, inReplyTo, references, delayedUntil, envelopeMailFrom, sendOptions);
        // Each send leaves a submission record; sweep the ones that can go
        // (throttled per account by the client).
        void client.pruneEmailSubmissions();
        // The send destroyed the saved draft and filed the message in Sent, but
        // the folder counts only followed once a push arrived, so Drafts kept
        // counting the sent draft for a moment after the composer closed
        // (#1412). Only for the active login: the store's folders are its own.
        if (useAuthStore.getState().client === client) void get().fetchMailboxes(client);
        // Refresh handled by UI layer for immediate feedback
        set({
          pendingUndoSend: result.scheduled && result.emailSubmissionId && result.sendAt
            ? {
                submissionId: result.emailSubmissionId,
                emailId: result.emailId,
                identityId,
                sendAt: result.sendAt,
                ...(picked ? { scheduledByUser: true } : { countsBefore }),
                isSmime: false,
                submissionAccountId: result.submissionAccountId,
                // Cross-account send: undo/send-now must talk to the account that
                // holds the submission, not the active one (#461).
                localAccountId: options?.localAccountId ?? sendingLogin(client),
              }
            : get().pendingUndoSend,
        });
        return picked && result.scheduled ? { ...result, scheduledByUser: true } : result;
      } catch (error) {
        // The network went away before anything was handed to the server
        // (the client says so: SendNotStartedError): keep it. Any other
        // failure may have come after the server took the message.
        if (outbox && error instanceof Error && error.name === 'SendNotStartedError' && outbox.shouldQueue(client)) {
          return outbox.queueEmail(client, queueArgs());
        }
        if (error instanceof SendUnconfirmedError) throw error;
        set({
          error: error instanceof Error ? error.message : "Failed to send email",
        });
        throw error;
      }
    },

    sendRawEmail: async (client, rawMimeBlob, identityId, delayedUntil, envelopeRecipients, options) => {
      // A plugin's send completing the composer's (S/MIME, PGP): signed and
      // encrypted with the user present, so the finished message can wait.
      const outbox = options?.outbox ? getOutboxHooks() : null;
      if (outbox?.shouldQueue(client)) return outbox.queueRaw(client, rawMimeBlob, { identityId, delayedUntil, envelopeRecipients, ...(options?.submission ? { submission: options.submission } : {}) });
      // Not isLoading, as in sendEmail.
      set({ error: null });
      try {
        const mailboxes = await client.getMailboxes();
        const sentMailbox = mailboxes.find(mb => mb.role === 'sent');
        if (!sentMailbox) throw new Error('No sent mailbox found');
        const draftsMailbox = mailboxes.find(mb => mb.role === 'drafts');
        const picked = scheduledByUser(delayedUntil);
        const result = await client.sendRawEmail(rawMimeBlob, identityId, sentMailbox.id, draftsMailbox?.id, delayedUntil, envelopeRecipients, undefined, options?.submission);
        void client.pruneEmailSubmissions();
        set({
          pendingUndoSend: result.scheduled && result.emailSubmissionId && result.sendAt
            ? {
                submissionId: result.emailSubmissionId,
                emailId: result.emailId,
                identityId,
                sendAt: result.sendAt,
                ...(picked ? { scheduledByUser: true } : {}),
                isSmime: true,
                submissionAccountId: result.submissionAccountId,
                localAccountId: options?.localAccountId ?? sendingLogin(client),
              }
            : get().pendingUndoSend,
        });
        return picked && result.scheduled ? { ...result, scheduledByUser: true } : result;
      } catch (error) {
        if (error instanceof SendUnconfirmedError) throw error;
        set({
          error: error instanceof Error ? error.message : "Failed to send email",
        });
        throw error;
      }
    },
  };
}
