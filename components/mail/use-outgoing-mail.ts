"use client";

import { useShallow } from "zustand/react/shallow";
import { useEffect, useRef, type MutableRefObject } from "react";
import { useTranslations } from "next-intl";
import type { ComposerDraftData } from "@/components/email/email-composer";
import { toastDraftOpenFailure } from "@/components/mail/use-compose-entries";
import type { ComposerMode } from "@/components/mail/use-composer-session";
import type { Email, Identity, Mailbox, SendEmailResult } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { MailDeepLink } from "@/lib/deep-links";
import type { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import { isFullCatalogReady, waitForFullCatalog } from "@/i18n/catalog-ready";
import { readerLoginOf } from "@/components/mail/reader-login";
import type { PlaceholderWords } from "@/lib/placeholder-check";
import { heldSendKey, markAnsweredByDraft, markOriginal, replyAnswer, replyKeyword, useReplySettlement } from "@/lib/outgoing/held-sends";
import { planArchiveAfterReply } from "@/lib/archive-after-reply";
import { keepUnsentQuickReply } from "@/lib/outgoing/unsent-quick-reply";
import { cachedIdentitiesForAccount } from "@/hooks/use-pro-multi-account-identities";
import { groupReplyAddressesForClients } from "@/lib/group-reply-addresses";
import { heldSend, pauseHeldSend, releaseHeldSend, replaceHeldSend, takeHeldSend, type AnsweredMessage, type HeldSendExtras } from "@/lib/outgoing/held-registry";
import { confirmUndo, onUndoConfirmed, undoFailureToast } from "@/lib/outgoing/undo";
import { SendCancelledCleanupError, partlyRefusedWarning, rescheduleFailureToast, rescheduledToast } from "@/lib/send-failure-message";
import { formatScheduledSendAt } from "@/lib/scheduled-send-label";
import { runUndoSendCountdown, startSendProgress, UNDO_TOAST_SLACK_MS, undoEndsAt } from "@/lib/outgoing/send-progress-toast";
import { RescheduleDroppedError, RescheduleRestoredError } from "@/lib/jmap/reschedule-error";
import { formatRejectedRecipients, SendUnconfirmedError } from "@/lib/jmap/email-submission";
import { fileReplyWithOriginal } from "@/lib/outgoing/file-with-original";
import { announceSent } from "@/lib/plugin-after-send";
import { prepareQuickReply, type QuickReplyQuestion } from "@/lib/outgoing/quick-reply";
import type { QuickReplyExtras } from "@/hooks/use-quick-reply";
import { embedSignatureImages, SIGNATURE_EMBED_CLASS, signatureImageLimits, signatureLinksSent } from "@/lib/signature-inline-images";
import { reportSignatureLinks, deferSignatureImages, fetchSignatureImage } from "@/lib/signature-image-fetch";
import { checkProtection } from "@/lib/outgoing/data-protection";
import { isUndoWindow as withinUndoDelay } from "@/lib/held-send";
import { undoDelayUntil } from "@/lib/outgoing/undo-delay";
import { automaticLabel, classifyOutgoing } from "@/lib/outgoing/classification";
import { quickReplyEnvelope, saveQuickReplyDraft } from "@/lib/outgoing/quick-reply-envelope";
import { sharedMailboxEmailOf, sourceRowMatcher } from "@/stores/email/routing";
import { sendComposerMessage, type ComposerMessage } from "@/lib/outgoing/send-composer-message";
import { discardSavedDraft } from "@/lib/compose/discard-saved-draft";
import { computeReplyThreadingHeaders } from "@/lib/email-threading";
import { buildReplySubject } from "@/lib/subject-prefix";
import { loadEnglishMessages } from "@/i18n/english-catalog";
import { refreshRepliedThread } from "@/lib/replied-thread";
import { clientForLogin, loginClientOf } from "@/lib/login-client";
import type { ReplyAnswer } from "@/lib/outgoing/composer-send-options";
import { emailKeyFor } from "@/lib/thread-utils";
import { formatDateTime } from "@/lib/date-format";
import { getMailboxPath } from "@/lib/mailbox-tree";
import { debug } from "@/lib/debug";
import { whenPolicySettled } from "@/stores/policy-store";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useOfflineStore } from "@/lib/offline/state";
import { emailWriteSource } from "@/stores/email/routing";
import type { EmailWriteSource, PendingUndoSend } from "@/stores/email/types";
import { toast } from "@/stores/toast-store";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";
import { actionKeyFor } from "@/lib/mail-origin";

/** Whether a reschedule is a "Send now": that one is to a second from the click (reader-toolbar.tsx). */
const isSendNow = (sendAt: string, now = Date.now()) => Date.parse(sendAt) <= now + 1000;

interface OutgoingMailOptions {
  client: IJMAPClient | null;
  isMobile: boolean;
  hasConversation?: boolean;
  setActiveView: (view: 'list' | 'viewer') => void;
  selectedEmail: Email | null;
  identities: Identity[];
  isScheduledView: boolean;
  sendDelaySeconds: number;
  pendingUndoSend: PendingUndoSend | null;
  activeAccountId: string | null;
  pendingDraft: ComposerDraftData | null;
  composerMode: ComposerMode;
  setShowComposer: (show: boolean) => void;
  setPendingDraft: (draft: ComposerDraftData | null) => void;
  openFreshComposer: (mode: ComposerMode, start?: { draft?: ComposerDraftData; draftText?: string; answers?: AnsweredMessage }) => void;
  /** The message the open composer answers, and where it is (see usePinnedPerSession in the mail page). */
  answeredEmailId: string | undefined;
  answeredEmailSource: EmailWriteSource | undefined;
  composerSourceEmail: Email | null | undefined;
  /** "File in folder"'s folders for the open composer. */
  composerFileTargets: Mailbox[] | undefined;
  confirmDialog: ReturnType<typeof useConfirmDialog>["confirm"];
  handleEditDraft: (email?: Email, source?: { accountId?: string; localAccountId?: string }, options?: { answers?: ReplyAnswer }) => Promise<void>;
  handleReply: (draftText?: string) => Promise<void>;
  applyMailDeepLinkRef: MutableRefObject<(link: MailDeepLink, opts?: { onLoad?: boolean; replyText?: string; fromAddress?: boolean }) => Promise<void>>;
  openEmail: (email: Email) => Promise<unknown>;
  /** Closes the open message and shows the list (the reader's Back). */
  backToList: () => void;
  /** Shows a sent reply at the end of the open conversation until the server has it (mail-p2-1). */
  echoSentReply: (replied: Email | null | undefined, sent: { emailId?: string; scheduledSendAt?: string; to: string[]; cc?: string[]; subject: string; text: string; fromEmail?: string; fromName?: string }) => void;
  dropEcho: (emailId: string | undefined) => void;
}

/**
 * Mail on its way out: sending from the composer and from the quick reply
 * box, what waits for a send in its Undo window and the toast that offers
 * Undo, Send now and View (mail-p2-8), and rescheduling or cancelling a
 * scheduled send.
 */
export function useOutgoingMail({
  client, isMobile, hasConversation = false, setActiveView, selectedEmail, identities, isScheduledView, sendDelaySeconds, pendingUndoSend,
  activeAccountId, pendingDraft, composerMode, setShowComposer, setPendingDraft, openFreshComposer, answeredEmailId,
  answeredEmailSource, composerSourceEmail, composerFileTargets, confirmDialog, handleEditDraft, handleReply,
  applyMailDeepLinkRef, openEmail, backToList, echoSentReply, dropEcho,
}: OutgoingMailOptions) {
  const emailStore = useEmailStoreApi();
  const t = useTranslations();
  const tCommon = useTranslations('common');
  const tComposer = useTranslations('email_composer');
  useEffect(() => signatureLinksSent.subscribe(urls => {
    toast.warning(tComposer('signature_images_not_embedded', { count: urls.length }), urls.join('\n'));
  }), [tComposer]);
  const tViewer = useTranslations('email_viewer');
  const tNotes = useTranslations('offlineConflicts');
  const settleReply = useReplySettlement();
  const lastUndoToastKeyRef = useRef<string | null>(null);
  const {
    selectEmail, sendEmail, refreshScheduledMetadata, fetchScheduledEmails, refreshCurrentMailbox,
    rescheduleScheduledEmail, cancelScheduledEmailForEdit, cancelUndoSend, clearPendingUndoSend,
  } = useEmailStore(useShallow((state) => ({
    selectEmail: state.selectEmail, sendEmail: state.sendEmail,
    refreshScheduledMetadata: state.refreshScheduledMetadata, fetchScheduledEmails: state.fetchScheduledEmails,
    refreshCurrentMailbox: state.refreshCurrentMailbox, rescheduleScheduledEmail: state.rescheduleScheduledEmail,
    cancelScheduledEmailForEdit: state.cancelScheduledEmailForEdit, cancelUndoSend: state.cancelUndoSend,
    clearPendingUndoSend: state.clearPendingUndoSend,
  })));

  /** When a scheduled message goes out, as the user reads times, if known. */
  // Reschedule from the list's menu, which does not wait for it: report here.
  const rescheduleListEmail = async (email: Email, delayedUntil: string) => {
    if (!client || !email.emailSubmissionId || !email.scheduledIdentityId) return;
    if (email.sourceAccountId && email.scheduledAccountId && email.sourceAccountId !== email.scheduledAccountId) return;
    try {
      const result = await rescheduleScheduledEmail(client, email.emailSubmissionId, email.id, email.scheduledIdentityId, delayedUntil, email.scheduledAccountId ?? email.sourceAccountId);
      announceRescheduled(result, delayedUntil);
    } catch (error) {
      console.error('Failed to reschedule the scheduled send:', error);
      const { title, message } = rescheduleFailureToast(error, tViewer, tComposer, scheduledTime(email.scheduledSendAt), tNotes);
      toast.error(title, message ? { message } : undefined);
    }
  };

  const scheduledTime = (sendAt: string | undefined) =>
    sendAt ? formatDateTime(sendAt, useSettingsStore.getState().timeFormat) : undefined;

  // R9: a reschedule says when the message goes out now.
  const announceRescheduled = (result: SendEmailResult, delayedUntil: string) => {
    const { kind, title, message } = rescheduledToast(result, tViewer, tComposer, formatScheduledSendAt(result.sendAt || delayedUntil, useSettingsStore.getState().timeFormat));
    toast[kind](isSendNow(delayedUntil) ? t('compose_send.sent') : title, message ? { message } : undefined);
  };

  const toastCancelFailure = (error: unknown, cancelFailedTitle: string) => {
    const { title, message } = undoFailureToast(error, tViewer, cancelFailedTitle);
    toast.error(title, message ? { message } : undefined);
  };

  const reportDraftOpenFailure = (error: unknown) => {
    toastDraftOpenFailure(t, error);
  };

  // A draft that's only on this device, opened from the outbox: the server
  // doesn't list it, so nothing else can open it while online. Also the
  // "Draft saved" toast's Open (openKeptDraft); empty ids there mean the
  // login and account in use.
  const draftToOpen = useOfflineStore((s) => s.draftToOpen);
  useEffect(() => {
    if (!draftToOpen || !client) return;
    useOfflineStore.setState({ draftToOpen: null });
    const login = draftToOpen.account || undefined;
    const jmapAccount = draftToOpen.jmap || undefined;
    const draftClient = clientForLogin(login, client);
    if (!draftClient) {
      toast.error(t('notifications.not_connected'));
      return;
    }
    void draftClient.getEmail(draftToOpen.id, jmapAccount, { throwOnError: true })
      .then((draft) => {
        if (draft) return handleEditDraft(draft, { accountId: jmapAccount, localAccountId: login });
        toast.error(t('deep_link.message_not_found'));
      })
      .catch(reportDraftOpenFailure);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the outbox asks, with the handler of that render
  }, [draftToOpen, client]);

  /**
   * "Cancel and edit" from the list or the viewer, neither of which waits for
   * it: the draft to open (null for S/MIME, which is composed again), or
   * undefined once a failure is reported.
   */
  const cancelScheduledForEdit = async (email: Email): Promise<Email | null | undefined> => {
    if (!client) return undefined;
    try {
      return await cancelScheduledEmailForEdit(client, email);
    } catch (error) {
      console.error('Failed to cancel the scheduled send for editing:', error);
      toastCancelFailure(error, tViewer('cancel_scheduled_failed'));
      return undefined;
    }
  };

  // "Cancel send": nothing goes out, and the message is back in Drafts. An
  // S/MIME message can't go back (it is encrypted) and only offers "Cancel
  // and compose again".
  const handleCancelScheduledSend = async (email: Email) => {
    if (email.isSmimeScheduled || email.scheduledUndoStatus !== 'pending') return;
    const open = emailStore.getState().selectedEmail;
    const wasOpen = !!open && emailKeyFor(open) === emailKeyFor(email);
    const restored = await cancelScheduledForEdit(email);
    if (restored === undefined) return;
    // The store closed it in the reader; on a phone the list comes back.
    if (wasOpen && isMobile) backToList();
    // Where it went, with Open, as Gmail's "Send cancelled" (compose-p3-10).
    toast.success(t('notifications.moved_to_mailbox', { mailbox: t('sidebar.mailboxes.drafts') }), {
      message: tViewer('send_cancelled'),
      action: restored ? {
        label: t('offlineDrafts.open'),
        onClick: () => {
          void handleEditDraft(restored, {
            accountId: email.scheduledAccountId,
            localAccountId: email.sourceClientAccountId ?? activeAccountId ?? undefined,
          }).catch(reportDraftOpenFailure);
        },
      } : undefined,
    });
  };

  // The answered message's own conversation, read again by the login and
  // account the reply was written to (refreshRepliedThread), so it shows the reply.
  const refreshAnsweredConversation = async (emailId: string | undefined, source: EmailWriteSource | undefined) => {
    if (!emailId || !client) return;
    try {
      await refreshRepliedThread(emailStore.getState, emailStore.setState, emailId, source, client);
    } catch (e) {
      debug.error('Failed to refresh replied thread after send:', e);
    }
  };
  // Undo: the message goes back where it was written, as it was.
  const restoreUndoneSend = async (
    held: HeldSendExtras | undefined,
    restored: Email | null | undefined,
    pending: { submissionAccountId?: string },
    undoLogin: string | undefined,
    undoClient: NonNullable<typeof client>,
  ): Promise<boolean> => {
    const origin = held?.origin;
    if (!origin || !restored) return false;
    // The message it answers, looked up by its id and where it is.
    const reopen = async ({ emailId, source }: AnsweredMessage): Promise<boolean> => {
      const store = emailStore.getState();
      const login = source?.clientAccountId ?? undoLogin;
      if (!login) return false;
      const isAnswered = sourceRowMatcher(store, emailId, login, source?.accountId ?? loginClientOf(login)?.getAccountId());
      if (store.selectedEmail && isAnswered(store.selectedEmail)) return true;
      const listed = store.emails.find(isAnswered);
      if (!listed) return false;
      return (await openEmail(listed)) === 'opened';
    };
    if (origin.kind === 'quick-reply') {
      // Back into its box when the message it answers is still open there;
      // otherwise it stays the draft the undone send left in Drafts, and the
      // notice says so (keepUnsentQuickReply).
      const outcome = await keepUnsentQuickReply({
        key: origin.key ?? '', text: origin.text, reason: null,
        save: async () => restored.id,
        openDraft: () => void handleEditDraft(restored, { accountId: pending.submissionAccountId, localAccountId: undoLogin }, { answers: origin.answers }).catch(reportDraftOpenFailure),
        labels: {
          savedToDrafts: t('email_viewer.quick_reply_saved_to_drafts'), copyInDrafts: t('email_viewer.quick_reply_copy_in_drafts'), open: t('compose_dock.open_draft'),
          copy: t('email_viewer.copy'), copied: t('notifications.copied_to_clipboard'), copyFailed: t('notifications.copy_failed'),
        },
      });
      if (outcome === 'box') {
        // In the box again, so the draft the server made of it goes.
        try {
          await undoClient.removeDraftVersion(restored.id, pending.submissionAccountId ?? undoClient.getAccountId(), restored.blobId);
        } catch (error) {
          debug.error('Undid a quick reply, but removing its draft failed:', error);
        }
      }
      return true;
    }
    const state: ComposerDraftData = {
      ...origin.state,
      draftId: restored.id,
      draftAccountId: pending.submissionAccountId ?? undoClient.getAccountId(),
      draftBlobId: restored.blobId,
      draftLocalAccountId: undoLogin,
      composerLogin: undoLogin,
    };
    // A reply docks under its message again; with that message gone from
    // view it opens in the pane, still as a reply.
    const answers = state.mode === 'compose' ? undefined : origin.answers;
    if (answers && !(await reopen(answers))) selectEmail(null);
    openFreshComposer(state.mode, { draft: state, answers });
    return true;
  };

  const pendingUndoKey = pendingUndoSend ? heldSendKey(pendingUndoSend) : null;
  useEffect(() => {
    if (!pendingUndoSend || !client) return;
    if (lastUndoToastKeyRef.current === pendingUndoKey) return;

    lastUndoToastKeyRef.current = pendingUndoKey;
    const pending = pendingUndoSend;
    const stillPending = () => {
      const current = emailStore.getState().pendingUndoSend;
      return current && heldSendKey(current) === pendingUndoKey ? current : null;
    };
    // The submission lives on the account that owns the sending identity,
    // which is not always the active one in the multi-account shell (#461).
    // Never another login, also not once that one is gone: the submission id
    // names another submission there.
    const undoClient = pending.localAccountId
      ? loginClientOf(pending.localAccountId)
      : client;
    const refuseSignedOut = () => toast.error(t('email_viewer.undo_send_signed_out'));
    // The login the draft is restored through. The classic shell leaves
    // `localAccountId` unset, and the user may switch logins before clicking
    // Undo: without this, the draft's next save would run through the new
    // active login and remove its old version by id in the wrong account.
    const undoLogin = pending.localAccountId ?? useAuthStore.getState().activeAccountId ?? undefined;
    // A send-delay window (seconds away) offers Undo for the whole delay from
    // now, and the server holds the message a moment longer, so Undo is never
    // offered once it is too late (undoEndsAt). A message scheduled for later
    // keeps the toast up a short while.
    const shownAt = Date.now();
    // "Send now" in the open message: it is on its way, nothing left to cancel.
    if (pending.scheduledByUser && isSendNow(pending.sendAt, shownAt)) return;
    const isUndoWindow = !pending.scheduledByUser && withinUndoDelay(pending.sendAt, shownAt);
    const undoDurationMs = isUndoWindow
      ? Math.max(undoEndsAt(Date.parse(pending.sendAt), shownAt, sendDelaySeconds) - shownAt, 1000)
      : Math.max(sendDelaySeconds, 8) * 1000;

    // A message scheduled for later says when it goes, and offers Cancel
    // where a send-delay window offers Undo send.
    let stopCountdown: (() => void) | undefined;
    const undoToastId = toast.success(isUndoWindow
      ? t('email_viewer.sending_in', { seconds: Math.ceil(undoDurationMs / 1000) })
      : t('compose_send.scheduled_for', { when: formatScheduledSendAt(pending.sendAt, useSettingsStore.getState().timeFormat) }), {
      // An undo window turns into "Sent" as Undo ends (runUndoSendCountdown).
      duration: isUndoWindow ? undoDurationMs + UNDO_TOAST_SLACK_MS : undoDurationMs,
      pauseOnHover: false,
      secondaryAction: (pending.emailId && pending.identityId)
        ? {
            label: t('email_viewer.send_now'),
            onClick: () => {
              if (!undoClient) return refuseSignedOut();
              void (async () => {
                try {
                  stopCountdown?.();
                  pauseHeldSend(undoClient, pending, true);
                  const result = await undoClient.rescheduleEmailSubmission(
                    pending.submissionId,
                    pending.emailId!,
                    pending.identityId!,
                    new Date(Date.now() + 1000).toISOString(),
                    // Shared-identity sends live in the shared account (#874).
                    pending.submissionAccountId,
                  );
                  // Only this send's: another may wait for its Undo meanwhile.
                  if (stillPending()) clearPendingUndoSend();
                  releaseHeldSend(undoClient, pending);
                  // The recipients are checked again for the release.
                  const refused = partlyRefusedWarning(result, tComposer);
                  if (refused) toast.warning(refused);
                  if (isScheduledView) await fetchScheduledEmails(client);
                } catch (error) {
                  console.error('Failed to send now:', error);
                  // The original was put back under a new id: show the undo
                  // toast again for that one so Undo still cancels it.
                  if (error instanceof RescheduleRestoredError) {
                    replaceHeldSend(undoClient, pending, error.restoredSubmissionId, error.restoredSendAt || pending.sendAt);
                    const current = stillPending();
                    if (current) {
                      emailStore.setState({ pendingUndoSend: { ...current, submissionId: error.restoredSubmissionId, sendAt: error.restoredSendAt || current.sendAt } });
                    }
                  } else if (error instanceof SendUnconfirmedError) {
                    takeHeldSend(undoClient, pending);
                    if (stillPending()) clearPendingUndoSend();
                    toast.warning(tComposer('send_timeout'));
                    return;
                  } else if (error instanceof RescheduleDroppedError) {
                    takeHeldSend(undoClient, pending);
                    if (emailStore.getState().pendingUndoSend?.submissionId === pending.submissionId) clearPendingUndoSend();
                  } else {
                    pauseHeldSend(undoClient, pending, false);
                  }
                  const { title, message } = rescheduleFailureToast(error, tViewer, tComposer, scheduledTime(pending.sendAt), tNotes);
                  toast.error(title, message ? { message } : undefined);
                }
              })();
            },
          }
        : undefined,
      action: {
        label: isUndoWindow ? t('email_viewer.undo_send') : tCommon('cancel'),
        onClick: () => {
          if (!undoClient) return refuseSignedOut();
          void (async () => {
            stopCountdown?.();
            const held = heldSend(undoClient, pending);
            onUndoConfirmed(pending, () => {
              takeHeldSend(undoClient, pending);
              dropEcho(pending.emailId);
            });
            let restored: Awaited<ReturnType<typeof cancelUndoSend>>;
            try {
              restored = await cancelUndoSend(undoClient, pending);
            } catch (error) {
              console.error('Failed to undo scheduled send:', error);
              if (error instanceof SendCancelledCleanupError) confirmUndo(pending);
              toastCancelFailure(error, t('email_viewer.undo_send_failed'));
              return;
            }
            // The send is undone; opening the draft or refreshing the list
            // failing is no reason to say otherwise.
            confirmUndo(pending);
            try {
              if (!pending.isSmime && await restoreUndoneSend(held, restored, pending, undoLogin, undoClient)) {
                // Back where it was written.
              } else if (restored && !pending.isSmime) {
                // Back in the Drafts of the account it was sent from, through
                // the login that sent it.
                await handleEditDraft(restored, { accountId: pending.submissionAccountId, localAccountId: undoLogin }).catch(reportDraftOpenFailure);
              }
              if (isScheduledView) await fetchScheduledEmails(client);
            } catch (error) {
              console.error('Undid the send, but reopening it failed:', error);
            }
          })();
        },
      },
    });

    // Counts down, then "Sent" with View (compose-p2-12).
    if (isUndoWindow) {
      const sentId = pending.emailId;
      const viewable = sentId && undoClient === client;
      const ownerAccountId = pending.submissionAccountId && pending.submissionAccountId !== client.getAccountId() ? pending.submissionAccountId : undefined;
      stopCountdown = runUndoSendCountdown(undoToastId, {
        undoEndsAt: shownAt + undoDurationMs,
        maxSeconds: sendDelaySeconds,
        sendingIn: (seconds) => t('email_viewer.sending_in', { seconds }),
        sent: t('compose_send.sent'),
        view: viewable
          ? { label: t('compose_send.view'), onClick: () => void applyMailDeepLinkRef.current({ kind: 'message', id: sentId, ownerAccountId, ...(undoLogin ? { accountId: undoLogin } : {}) }) }
          : undefined,
      });
    }

    const timer = setTimeout(() => {
      if (stillPending()) clearPendingUndoSend();
    }, undoDurationMs);
    // Not scheduled mail: Scheduled leaves it out, and asks again once the
    // server let it go (compose-p3-9). Not undone with the effect: clearing
    // the pending undo above re-runs this effect before the release.
    if (isUndoWindow) {
      emailStore.getState().noteUndoHold(client, pending.submissionId, pending.sendAt);
    }

    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cancelUndoSend, clearPendingUndoSend, client, fetchScheduledEmails, isScheduledView, pendingUndoKey, sendDelaySeconds, t, tComposer, tViewer]);

  const handleEmailSend = async (data: ComposerMessage, composerState?: ComposerDraftData) => {
    // Nothing is sent: the composer keeps what only goes once the mail is out.
    if (!client) return false;

    // Sending from an identity that belongs to another connected account has
    // to go through that account's own client: the identity id is only valid
    // on its own server, and an unknown id makes the server fall back to the
    // active account's primary identity - which then signs the message with
    // the wrong DKIM key (#461). The draft was saved against the same account.
    const sendClient = clientForLogin(data.localAccountId, client);
    // That login has no client: nothing leaves through another login, which
    // would send it as its own user. The composer keeps the message.
    if (!sendClient) {
      toast.error(t('notifications.error_sending'), t('notifications.not_connected'));
      return false;
    }

    // Separates "the submission failed" from "a follow-up step failed". Only the
    // former may propagate: the composer treats a resolved onSend as a delivered
    // message and wipes its fields, so swallowing a real send failure here lost
    // the user's message without so much as a toast (#702).
    let submitted = false;

    // The composer closes at once and "Sending…" shows meanwhile. A send that
    // fails comes back through onSendFailed, which opens the composer again.
    setShowComposer(false);
    setPendingDraft(null);
    if (isMobile && !emailStore.getState().selectedEmail && !hasConversation) setActiveView('list');
    const progress = startSendProgress({
      sending: t('compose_send.sending'),
      sent: t('compose_send.sent'),
      view: t('compose_send.view'),
    });

    try {
      const effectiveMode = pendingDraft?.mode ?? composerMode;
      const originalEmailId = answeredEmailId;

      const answers = replyAnswer(originalEmailId, effectiveMode, answeredEmailSource) ?? data.answers;
      const result = await sendComposerMessage(sendEmail, sendClient, { ...data, answers });
      submitted = true;
      announceSent(result, data, sendClient);
      // "Sent" with View. A delayed or scheduled send gets the undo toast, and
      // a filing error, a refused recipient or the offline outbox say so themselves.
      if (result.scheduled || result.filingError || result.rejectedRecipients?.length || result.queued) {
        progress.dismiss();
      } else {
        const sentId = result.emailId;
        const ownerAccountId = result.emailAccountId && result.emailAccountId !== sendClient.getAccountId() ? result.emailAccountId : undefined;
        // "View" names the login the message went out through: by the time
        // it is clicked another login may be the active one, where the id is
        // another message.
        const sentLogin = data.localAccountId ?? useAuthStore.getState().activeAccountId ?? undefined;
        progress.sent(sentId && sendClient === client
          ? () => void applyMailDeepLinkRef.current({ kind: 'message', id: sentId, ownerAccountId, ...(sentLogin ? { accountId: sentLogin } : {}) })
          : undefined);
      }
      // Sending an edited draft destroys it server-side - and every autosave
      // before that already replaced it under a fresh id (createDraft is a
      // destroy+create). If the email on display is the draft this session
      // was opened from, or its latest autosaved successor, clear the
      // selection like a delete does.
      if (selectedEmail && (selectedEmail.id === data.draftId || selectedEmail.id === pendingDraft?.draftId)) {
        selectEmail(null);
      }
      // On a phone the composer takes over the reading pane. With no message
      // open behind it, that pane is empty and has no way back to the list.
      if (isMobile && !emailStore.getState().selectedEmail && !hasConversation) setActiveView('list');
      if (result.filingError) {
        // The mail went out, but a post-send step (filing to Sent /
        // removing the old draft) was rejected - warn instead of staying
        // silent, so a stale draft row is not mistaken for a failed send
        // and re-sent (#592).
        toast.warning(t('email_composer.send_filing_warning'));
      }
      if (result.rejectedRecipients?.length) {
        // The server refused some recipients while accepting the rest; no
        // bounce will follow for these, so this is the only notice (#1123).
        toast.warning(t('email_composer.send_some_recipients_rejected'), {
          message: formatRejectedRecipients(result.rejectedRecipients),
          duration: 15000,
        });
      }
      // Mark the original email with $answered or $forwarded keyword. Route the
      // write to the email's own account so the flag lands on shared/group-mailbox
      // messages instead of being dropped against the reaching account. (#281)
      // This runs before the scheduled early-return: the undo-send delay is a
      // HOLDFOR submission, so `scheduled` is true for every delayed send and
      // the flag was never set. (#985)
      // In the Undo window the flag waits until the message really goes, and
      // Undo brings the composer back as it was, where it was (mail-p2-8).
      const answeredSource = answeredEmailSource;
      const keyword = replyKeyword(effectiveMode);
      // "File in folder": the reply goes into the folder too, and the
      // original moves there. Like the flag, only once the message has gone.
      const fileFolder = data.fileInMailboxId ? composerFileTargets?.find(m => m.id === data.fileInMailboxId) : undefined;
      const fileWithOriginal = async () => {
        if (!fileFolder || !originalEmailId) return;
        // The logins as they were at the send, as `client` is: once the Undo
        // time is over, another one may be the active one.
        const originalLogin = answeredSource?.clientAccountId ?? activeAccountId ?? undefined;
        const originalClient = clientForLogin(answeredSource?.clientAccountId, client);
        if (!originalClient) return;
        const originalAccountId = answeredSource?.accountId && answeredSource.accountId !== originalClient.getAccountId()
          ? answeredSource.accountId : undefined;
        const sendLogin = data.localAccountId ?? activeAccountId ?? undefined;
        const filed = await fileReplyWithOriginal({
          folder: fileFolder,
          client: originalClient,
          accountId: originalAccountId,
          reply: result.emailId ? { id: result.emailId, accountId: result.emailAccountId, sameLogin: sendLogin === originalLogin } : undefined,
          moveOriginal: async () => {
            const store = emailStore.getState();
            // In the list on screen: moved like any other move, so the row goes
            // and plugins hear of it. Otherwise straight by its id. By login and
            // account: another folder may be listed by now, whose ids are the same.
            const row = originalLogin && store.emails.find(
              sourceRowMatcher(store, originalEmailId, originalLogin, originalAccountId ?? originalClient.getAccountId()));
            if (row) return store.moveToMailboxCrossAware(originalClient, originalEmailId, fileFolder.id, actionKeyFor(row));
            await originalClient.moveEmail(originalEmailId, fileFolder.originalId ?? fileFolder.id, originalAccountId);
            return true;
          },
        });
        const folderName = getMailboxPath(fileFolder, composerFileTargets ?? []);
        if (!filed.originalMoved || (result.emailId && !filed.replyFiled && !filed.replyElsewhere)) {
          toast.warning(t('email_composer.file_in_failed', { folder: folderName }));
        } else if (filed.replyElsewhere) {
          toast.info(t('email_composer.file_in_reply_elsewhere', { folder: folderName }));
        }
      };
      // "Archive after replying": bound now to the login the original was
      // read through, and run with the flag, so an undone send archives
      // nothing. Not with "File in folder", which already moves it.
      const archivePlan = fileFolder ? null : planArchiveAfterReply({
        mode: effectiveMode,
        email: composerSourceEmail,
        emailId: originalEmailId,
        client: clientForLogin(answeredSource?.clientAccountId, client),
        accountId: answeredSource?.accountId,
      });
      await settleReply(sendClient, result, async () => {
        if (originalEmailId && keyword) await markOriginal(client, originalEmailId, keyword, answeredSource, result);
        // A reply draft opened again: whatever message is open beside it.
        else if (data.answers || data.inReplyTo?.length) await markAnsweredByDraft(client, sendClient, result, data);
        await fileWithOriginal();
      }, archivePlan, composerState ? {
        kind: 'composer', state: composerState,
        answers: originalEmailId ? { emailId: originalEmailId, source: answeredSource, email: composerSourceEmail?.id === originalEmailId ? composerSourceEmail : undefined } : undefined,
      } : undefined, answers);
      if (effectiveMode === 'reply' || effectiveMode === 'replyAll') {
        const replied = composerSourceEmail?.id === originalEmailId ? composerSourceEmail : null;
        echoSentReply(replied, {
          scheduledSendAt: result.scheduledByUser ? result.sendAt : undefined,
          emailId: result.emailId, to: data.to, cc: data.cc, subject: data.subject, text: data.body,
          fromEmail: data.fromEmail, fromName: data.fromName,
        });
      }

      if (result.scheduled) {
        await refreshScheduledMetadata(client, { skipPrune: true, joinInFlight: true });
        if (isScheduledView) {
          await fetchScheduledEmails(client);
        } else {
          await refreshCurrentMailbox(client);
        }
        await refreshAnsweredConversation(originalEmailId, answeredSource);
        return;
      }

      // Refresh the current mailbox to update the UI
      if (!isScheduledView) {
        await refreshCurrentMailbox(client);
        await refreshAnsweredConversation(originalEmailId, answeredSource);
      }
    } catch (error) {
      console.error("Failed to send email:", error);
      if (submitted) progress.sent();
      else progress.dismiss();
      // Post-send bookkeeping - refreshing Sent, flagging the original as
      // answered, re-reading the thread - is cosmetic once the mail is out.
      if (!submitted) throw error;
    }
  };

  const handleDiscardDraft = async (draftId: string, draft?: { accountId?: string; localAccountId?: string; blobId?: string }) => {
    if (!client) return;
    await discardSavedDraft(draftId, draft, () => toast.error(t('email_composer.discard_signed_out')), () => toast.info(t('email_viewer.quick_reply_copy_in_drafts')));
  };

  // Before an automatic sign-out: the typed quick reply is kept as a draft.
  const handleSaveQuickReplyDraft = async (body: string, extra?: { identityId?: string; email?: Email; login?: string; draftId?: string }): Promise<string | void> => {
    // `email` and `login`: the message a reply that did not go out answers,
    // when the reader has moved on. Saved through that message's login, from
    // that login's addresses, as its quick reply would have been sent.
    if (!body.trim()) return;
    const answered = extra?.email ?? selectedEmail;
    const login = extra?.login;
    const saveClient = login ? loginClientOf(login) : client;
    if (!saveClient || !answered) return;
    const saveIdentities = !login || login === activeAccountId ? identities : (cachedIdentitiesForAccount(login) ?? []);
    const sharedEmail = sharedMailboxEmailOf(emailStore.getState(), answered, { clientAccountId: login });
    // A group identity among them is not self-sent in the personal mailbox (#2699).
    const groupEmails = groupReplyAddressesForClients([saveClient], saveIdentities.map((identity) => identity.email));
    return saveQuickReplyDraft({
      client: saveClient, email: answered, identities: saveIdentities, body, replyPrefix: t('email_composer.prefix.reply'),
      pluginIdentityId: extra?.identityId, draftId: extra?.draftId,
      sharedMailboxEmail: sharedEmail,
      groupEmails,
    });
  };

  // Resolves true once the reply went out (or was scheduled), false when it
  // stopped before sending, so the quick-reply box keeps the text, and nothing
  // when the text goes on in the full composer.
  const handleQuickReply = async (body: string, extra?: QuickReplyExtras): Promise<boolean | void> => {
    if (!client || !selectedEmail) return false;
    const originalSource = emailWriteSource(emailStore.getState, selectedEmail, client);

    // The quick reply sends through the active login, from its identities.
    // A message of another login (a row of the unified inbox, that login's
    // folder in the Pro sidebar) is answered in the full composer with the
    // typed text, where the From address shows which login it leaves from;
    // a login without a connection sends nothing and the text stays here.
    const messageLogin = readerLoginOf(emailStore.getState, selectedEmail);
    if (messageLogin && messageLogin !== activeAccountId) {
      if (!loginClientOf(messageLogin)) {
        toast.error(t('notifications.error_sending'), t('notifications.not_connected'));
        return false;
      }
      await handleReply(body);
      return;
    }

    // Quick reply follows the composer's addressing rules and sends from the
    // address the message was delivered to (lib/outgoing/quick-reply-envelope.ts),
    // or the one a plugin picked, which the box shows.
    const sharedEmail = sharedMailboxEmailOf(emailStore.getState(), selectedEmail);
    // A group identity among the user's own is not self-sent in the personal
    // mailbox (#2699); in the group's own mailbox only that address counts (#2194).
    const groupEmails = groupReplyAddressesForClients([client], identities.map((identity) => identity.email));
    const { recipients, sendingIdentity, primaryIdentity } = quickReplyEnvelope(
      selectedEmail,
      identities,
      extra?.identityId,
      sharedEmail,
      groupEmails,
    );
    if (recipients.length === 0) {
      throw new Error("No sender email found");
    }
    const headerFromEmail = sendingIdentity?.email;
    const headerFromName = sendingIdentity?.name || undefined;

    // Alias and shared identities frequently carry no signature of their own,
    // so fall back to the primary's - the composer does the same
    // (`signatureIdentity`). Without it, quick-replying from a shared mailbox
    // silently drops the user's signature.
    const { hasSignature, withSignatureContent } = await import("@/lib/compose/signature-content");
    const signatureIdentity = withSignatureContent(hasSignature(sendingIdentity) ? sendingIdentity : primaryIdentity);
    // The classification label (enterprise pack): the original's, else the
    // default. A required label with neither: the full composer, with the
    // typed text, to pick one. Nothing is asked or sent before that.
    await whenPolicySettled();
    const quickLabel = automaticLabel({ email: headerFromEmail, accountId: activeAccountId }, {
      headers: selectedEmail.headers,
      from: selectedEmail.from,
      accountId: selectedEmail.sourceClientAccountId,
    });
    if (quickLabel.label?.requireEncryption) {
      toast.info(t('classification.encryption_required'));
      await handleReply(body);
      return;
    }
    if (quickLabel.missing) {
      toast.info(t('classification.quick_reply_needs_label'));
      await handleReply(body);
      return;
    }

    // The same warnings, checks and finalisers as the composer's send
    // (lib/outgoing/send-pipeline.ts): a quick reply is no way around them.
    const settings = useSettingsStore.getState();
    const askBeforeQuickReply = async (question: QuickReplyQuestion) => {
      if (!isFullCatalogReady()) await waitForFullCatalog();
      switch (question.kind) {
        case 'placeholders':
          return confirmDialog({
            title: t('email_composer.placeholder_warning.title'),
            message: `${t('email_composer.placeholder_warning.message')} ${t('email_composer.placeholder_warning.found')}: ${question.found.join(', ')}`,
            confirmText: t('email_composer.placeholder_warning.send_anyway'),
            cancelText: t('email_composer.placeholder_warning.back'),
          });
        case 'attachment':
          return confirmDialog({
            title: t('email_composer.forgot_attachment.title'),
            message: t('email_composer.forgot_attachment.message', { keyword: question.keyword }),
            confirmText: t('email_composer.forgot_attachment.send_anyway'),
            cancelText: t('email_composer.forgot_attachment.back'),
          });
        case 'send':
          return confirmDialog({
            title: t('email_composer.send_confirm.title'),
            message: t('email_composer.send_confirm.message', { count: recipients.length }),
            confirmText: t('email_composer.send'),
          });
      }
    };
    // RFC 5322 §3.6.4 threading - keep the conversation stitched together (#234).
    const threading = computeReplyThreadingHeaders({
      messageId: selectedEmail.messageId,
      references: selectedEmail.references,
    });
    const replySubject = buildReplySubject(selectedEmail.subject || t('email_viewer.no_subject'), t('email_composer.prefix.reply'));
    // English fill-in words besides the UI language's, as the composer: AI
    // drafts and templates are often English. Without the English catalog
    // (offline, never loaded) the UI language's words still count.
    const englishPlaceholderWords = settings.placeholderWarningEnabled
      ? await loadEnglishMessages()
        .then((en) => (en as { email_composer: { placeholder_words: PlaceholderWords } }).email_composer.placeholder_words)
        .catch(() => null)
      : null;
    const prepared = await prepareQuickReply({
      body,
      signatureIdentity,
      sendingIdentity,
      separator: settings.signatureSeparatorEnabled,
      // The user's reply/forward signature toggle: off sends the bare text.
      insertSignature: settings.signatureReplyForwardEnabled,
      to: recipients,
      fromEmail: headerFromEmail,
      identityId: sendingIdentity?.id,
      subject: replySubject,
      inReplyTo: threading?.inReplyTo?.[0],
      composerId: extra?.composerId,
      // The typed text is escaped, so every image in the HTML body comes from
      // the signature.
      embedImages: async (html) => {
        if (!html.includes(SIGNATURE_EMBED_CLASS)) return html;
        const embedded = await embedSignatureImages(html, url => fetchSignatureImage(url, extra?.signal), {
          scope: 'signature', signature: sendingIdentity?.htmlSignature, defer: deferSignatureImages(client), ...signatureImageLimits(client),
        });
        // Leaving the reader stops the download. The confirmed reply can
        // still go through the remaining checks with the picture linked.
        if (embedded.failed.length > 0 && reportSignatureLinks()) {
          toast.warning(t('email_composer.signature_images_not_embedded', { count: embedded.failed.length }), embedded.failed.join('\n'));
        }
        return embedded.html;
      },
      // A plugin that said no told the user; one that crashed didn't.
      onSendCheckStopped: (outcome) => {
        if (outcome === 'failed') toast.error(t('email_composer.send_guard_failed'));
        if (outcome === 'guard-loading') toast.error(t('send_guards.not_running'));
        if (outcome === 'guard-failed') toast.error(t('send_guards.stopped_working'));
      },
      questions: {
        // The fill-in words of the UI language and of English, as the composer.
        placeholderWords: settings.placeholderWarningEnabled
          ? [...(englishPlaceholderWords ? [englishPlaceholderWords] : []), t.raw('email_composer.placeholder_words')]
          : null,
        attachmentKeywords: settings.attachmentReminderEnabled ? settings.attachmentReminderKeywords : null,
        confirmSend: settings.sendConfirmation,
        ask: askBeforeQuickReply,
      },
    });
    if (!prepared) return false;
    const { html: finalHtmlBody, text: finalBody } = prepared;

    const originalEmailId = selectedEmail.id;
    const quickAnswer = replyAnswer(originalEmailId, 'reply', originalSource);
    const sendDelaySeconds = useSettingsStore.getState().sendDelaySeconds;
    let delayedUntil: string | undefined;
    if (sendDelaySeconds > 0) {
      const sendingAccountId = await client.resolveSendAccountId?.(headerFromEmail);
      if (!client.hasDelayedSend(sendingAccountId)) {
        // As in the composer: only a delay the user picked asks.
        const confirmed = !useSettingsStore.getState().explicitSettings.includes('sendDelaySeconds') || await (async () => {
          if (!isFullCatalogReady()) await waitForFullCatalog();
          return confirmDialog({
            title: t('email_composer.send_delay_unsupported_title'),
            message: t('email_composer.send_delay_unsupported_confirm'),
            confirmText: t('email_composer.send'),
          });
        })();
        if (!confirmed) return false;
      } else {
        delayedUntil = undoDelayUntil(sendDelaySeconds);
      }
    }

    // The label goes on last, as in the composer.
    const labelled = classifyOutgoing(quickLabel.policy, quickLabel.label, { subject: replySubject });
    if (!await checkProtection({
      accountId: activeAccountId, senderEmail: headerFromEmail, label: quickLabel.label?.id, recipients,
      subject: replySubject, text: finalBody, files: [],
    }, {
      block: message => toast.error(message),
      inform: message => toast.info(message),
      confirm: async message => {
        if (!isFullCatalogReady()) await waitForFullCatalog();
        return confirmDialog({
          title: t('email_composer.send_confirm.title'), message, confirmText: t('email_composer.send'),
        });
      },
    })) return false;

    // A login that ended while the reader was closing cannot send.
    const auth = useAuthStore.getState();
    if (!auth.isAuthenticated || clientForLogin(activeAccountId, auth.client) !== client) return false;

    // Send reply with just the body text
    const result = await sendEmail(
      client,
      recipients,
      labelled.subject,
      finalBody,
      undefined,
      undefined,
      sendingIdentity?.id,
      headerFromEmail,
      undefined,
      headerFromName,
      finalHtmlBody,
      undefined,
      threading?.inReplyTo,
      threading?.references,
      delayedUntil,
      undefined,
      // Every step ran, so offline mode may keep the reply in its outbox (#523).
      {
        ...(labelled.labelHeaders ? { labelHeaders: labelled.labelHeaders } : {}),
        // It has no options of its own: "Require secure delivery by default" holds.
        ...(settings.requireTlsDefault && client.supportsSubmissionExtension?.('REQUIRETLS') ? { requireTls: true } : {}),
        outbox: true,
        localAccountId: activeAccountId ?? undefined,
        answers: quickAnswer,
      },
    );
    // As after the composer's send: the server refused some recipients, held
    // reply or not, and nothing else would say they never get it.
    const refused = partlyRefusedWarning(result, tComposer);
    if (refused) toast.warning(refused);

    // Mark the original email as answered. Route the write to the email's own
    // account so the flag lands on shared/group-mailbox messages instead of
    // being dropped against the reaching account. (#281) Runs before the
    // scheduled early-return so a delayed (undo-send) reply is flagged too. (#985)
    // In the Undo window it waits until the reply really goes (mail-p2-8).
    // "Archive after replying", as after the composer's send.
    const archivePlan = planArchiveAfterReply({
      mode: 'reply',
      email: selectedEmail,
      emailId: originalEmailId,
      client: clientForLogin(originalSource.clientAccountId, client),
      accountId: originalSource.accountId,
    });
    await settleReply(client, result, () => markOriginal(client, originalEmailId, '$answered', originalSource, result), archivePlan,
      { kind: 'quick-reply', emailId: originalEmailId, text: body, answers: quickAnswer, ...(extra?.quickReplyKey ? { key: extra.quickReplyKey } : {}) }, quickAnswer);
    echoSentReply(selectedEmail, {
      emailId: result.emailId, to: recipients, subject: labelled.subject, text: finalBody,
      fromEmail: headerFromEmail, fromName: headerFromName,
    });

    if (result.scheduled) {
      await refreshScheduledMetadata(client);
      // As below: a failed refresh must not reach the quick-reply box.
      try {
        await refreshCurrentMailbox(client);
        await refreshAnsweredConversation(originalEmailId, originalSource);
      } catch (error) {
        console.error('Quick reply scheduled, but refreshing the view failed:', error);
      }
      return true;
    }

    if (!refused && !result.queued) toast.success(t('notifications.email_sent'));

    // The reply is out: a failed refresh from here on must not reach the
    // quick-reply box, which would report the send as failed and invite a
    // duplicate.
    try {
      // Refresh emails to show the sent reply
      await refreshCurrentMailbox(client);
      await refreshAnsweredConversation(originalEmailId, originalSource);
    } catch (error) {
      console.error('Quick reply sent, but refreshing the view failed:', error);
    }
    return true;
  };

  return {
    handleEmailSend, handleDiscardDraft, handleSaveQuickReplyDraft, handleQuickReply, rescheduleListEmail,
    announceRescheduled, cancelScheduledForEdit, handleCancelScheduledSend, reportDraftOpenFailure,
  };
}
