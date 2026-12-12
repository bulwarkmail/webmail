"use client";

import { useShallow } from "zustand/react/shallow";
import { useEffect, useRef, type MutableRefObject } from "react";
import { useTranslations } from "next-intl";
import type { ComposerDraftData } from "@/components/email/email-composer";
import type { ComposerMode } from "@/components/mail/use-composer-session";
import type { Email, Identity, Mailbox, SendEmailResult } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { MailDeepLink } from "@/lib/deep-links";
import type { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import { readerLoginOf } from "@/components/mail/reader-login";
import type { PlaceholderWords } from "@/lib/placeholder-check";
import { isUndoWindow } from "@/lib/held-send";
import { planArchiveAfterReply, runArchiveAfterReply, type ArchiveAfterReply } from "@/lib/archive-after-reply";
import { useQuickReplyRestoreStore } from "@/stores/quick-reply-restore-store";
import { cancelFailureToast, partlyRefusedWarning, rescheduleFailureToast, rescheduledToast } from "@/lib/send-failure-message";
import { formatScheduledSendAt } from "@/lib/scheduled-send-label";
import { runUndoSendCountdown, startSendProgress, UNDO_TOAST_SLACK_MS, undoEndsAt } from "@/lib/outgoing/send-progress-toast";
import { RescheduleRestoredError } from "@/lib/jmap/reschedule-error";
import { formatRejectedRecipients } from "@/lib/jmap/email-submission";
import { toastWithUndo, undoLabels, undoMoveAction } from "@/lib/email-action-toast";
import { fileReplyWithOriginal } from "@/lib/outgoing/file-with-original";
import { announceSent, cancelAnnouncedSend, releaseAnnouncedSend } from "@/lib/plugin-after-send";
import { prepareQuickReply, type QuickReplyQuestion } from "@/lib/outgoing/quick-reply";
import { checkProtection } from "@/lib/outgoing/data-protection";
import { undoDelayUntil } from "@/lib/outgoing/undo-delay";
import { automaticLabel, classifyOutgoing } from "@/lib/outgoing/classification";
import { quickReplyEnvelope, saveQuickReplyDraft } from "@/lib/outgoing/quick-reply-envelope";
import { sendComposerMessage, type ComposerMessage } from "@/lib/outgoing/send-composer-message";
import { discardSavedDraft } from "@/lib/compose/discard-saved-draft";
import { computeReplyThreadingHeaders } from "@/lib/email-threading";
import { buildReplySubject } from "@/lib/subject-prefix";
import { loadEnglishMessages } from "@/i18n/english-catalog";
import { refreshRepliedThread } from "@/lib/replied-thread";
import { clientForLogin, loginClientOf } from "@/lib/login-client";
import { emailKeyFor } from "@/lib/thread-utils";
import { formatDateTime, getMailboxPath } from "@/lib/utils";
import { debug } from "@/lib/debug";
import { whenPolicySettled } from "@/stores/policy-store";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useOfflineStore } from "@/lib/offline/state";
import { emailWriteSource } from "@/stores/email/routing";
import type { EmailWriteSource, PendingUndoSend } from "@/stores/email/types";
import { toast } from "@/stores/toast-store";

/** What waits with a send in its Undo window (mail-p2-8). */
type HeldSendExtras = {
  emailId?: string;
  /** Marks the answered message; runs once the message really goes. */
  answer?: () => Promise<void>;
  origin?:
    | { kind: 'quick-reply'; emailId: string; text: string }
    | { kind: 'composer'; state: ComposerDraftData; sourceEmailId?: string };
};

interface OutgoingMailOptions {
  client: IJMAPClient | null;
  isMobile: boolean;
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
  openFreshComposer: (mode: ComposerMode, start?: { draft?: ComposerDraftData; draftText?: string }) => void;
  /** The message the open composer answers, and where it is (see usePinnedPerSession in the mail page). */
  answeredEmailId: string | undefined;
  answeredEmailSource: EmailWriteSource | undefined;
  composerSourceEmail: Email | null | undefined;
  /** "File in folder"'s folders for the open composer. */
  composerFileTargets: Mailbox[] | undefined;
  confirmDialog: ReturnType<typeof useConfirmDialog>["confirm"];
  handleEditDraft: (email?: Email, source?: { accountId?: string; localAccountId?: string }) => Promise<void>;
  handleReply: (draftText?: string) => Promise<void>;
  applyMailDeepLinkRef: MutableRefObject<(link: MailDeepLink, opts?: { onLoad?: boolean; replyText?: string; fromAddress?: boolean }) => Promise<void>>;
  openEmail: (email: Email) => Promise<unknown>;
  /** Closes the open message and shows the list (the reader's Back). */
  backToList: () => void;
  /** Shows a sent reply at the end of the open conversation until the server has it (mail-p2-1). */
  echoSentReply: (replied: Email | null | undefined, sent: { emailId?: string; to: string[]; cc?: string[]; subject: string; text: string; fromEmail?: string; fromName?: string }) => void;
  dropEcho: (emailId: string | undefined) => void;
}

/**
 * Mail on its way out: sending from the composer and from the quick reply
 * box, what waits for a send in its Undo window and the toast that offers
 * Undo, Send now and View (mail-p2-8), and rescheduling or cancelling a
 * scheduled send.
 */
export function useOutgoingMail({
  client, isMobile, setActiveView, selectedEmail, identities, isScheduledView, sendDelaySeconds, pendingUndoSend,
  activeAccountId, pendingDraft, composerMode, setShowComposer, setPendingDraft, openFreshComposer, answeredEmailId,
  answeredEmailSource, composerSourceEmail, composerFileTargets, confirmDialog, handleEditDraft, handleReply,
  applyMailDeepLinkRef, openEmail, backToList, echoSentReply, dropEcho,
}: OutgoingMailOptions) {
  const t = useTranslations();
  const tCommon = useTranslations('common');
  const tComposer = useTranslations('email_composer');
  const tViewer = useTranslations('email_viewer');
  const undo = undoLabels(useTranslations('notifications'));
  const lastUndoToastSubmissionRef = useRef<string | null>(null);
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
    try {
      const result = await rescheduleScheduledEmail(client, email.emailSubmissionId, email.id, email.scheduledIdentityId, delayedUntil, email.scheduledAccountId);
      announceRescheduled(result, delayedUntil);
    } catch (error) {
      console.error('Failed to reschedule the scheduled send:', error);
      const { title, message } = rescheduleFailureToast(error, tViewer, tComposer, scheduledTime(email.scheduledSendAt));
      toast.error(title, message ? { message } : undefined);
    }
  };

  const scheduledTime = (sendAt: string | undefined) =>
    sendAt ? formatDateTime(sendAt, useSettingsStore.getState().timeFormat) : undefined;

  // R9: a reschedule says when the message goes out now.
  const announceRescheduled = (result: SendEmailResult, delayedUntil: string) => {
    const { kind, title, message } = rescheduledToast(result, tViewer, tComposer, formatScheduledSendAt(result.sendAt || delayedUntil, useSettingsStore.getState().timeFormat));
    toast[kind](title, message ? { message } : undefined);
  };

  const toastCancelFailure = (error: unknown, cancelFailedTitle: string) => {
    const { title, message } = cancelFailureToast(error, tViewer, cancelFailedTitle);
    toast.error(title, message ? { message } : undefined);
  };

  // The send is cancelled and the message back in Drafts by then.
  const reportDraftOpenFailure = (error: unknown) => {
    console.error('Cancelled the scheduled send, but opening the draft failed:', error);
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
    void draftClient.getEmail(draftToOpen.id, jmapAccount)
      .then((draft) => (draft ? handleEditDraft(draft, { accountId: jmapAccount, localAccountId: login }) : undefined))
      .catch((error) => console.error('Opening a draft kept on this device failed:', error));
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
    const wasOpen = useEmailStore.getState().selectedEmail?.id === email.id;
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

  // A send in its Undo window (mail-p2-8): what waits until it really goes
  // (the answered flag), and where Undo puts it back. Keyed by submission.
  const heldSendsRef = useRef(new Map<string, HeldSendExtras>());
  const releaseHeldSend = (submissionId: string) => {
    const held = heldSendsRef.current.get(submissionId);
    if (!held) return;
    heldSendsRef.current.delete(submissionId);
    void held.answer?.();
  };
  // "Archive after replying", once the reply has gone, with Undo in its toast.
  // No "Confirm before archiving": the user asked for it with the setting,
  // and after an Undo window the dialog would come up in the middle of
  // whatever they do by then.
  const archiveAfterReply = async (plan: ArchiveAfterReply) => {
    try {
      const restore = await runArchiveAfterReply(plan, useAuthStore.getState().client);
      if (restore) toastWithUndo(t('mail_list_extra.archived'), undoMoveAction(plan.client, restore, undo));
    } catch (error) {
      debug.error('Archive after replying failed:', error);
      toast.error(t('notifications.error_archiving'), error instanceof Error ? error.message : undefined);
    }
  };
  /** True when the send waits in its Undo window; `extras` then wait with it. */
  const holdSend = (result: SendEmailResult, extras: Omit<HeldSendExtras, 'emailId'>): boolean => {
    if (!result.scheduled || !result.emailSubmissionId || !isUndoWindow(result.sendAt)) return false;
    const submissionId = result.emailSubmissionId;
    heldSendsRef.current.set(submissionId, { ...extras, emailId: result.emailId });
    const remainingMs = Math.max(Date.parse(result.sendAt!) - Date.now(), 0);
    setTimeout(() => releaseHeldSend(submissionId), remainingMs);
    return true;
  };
  // Flags the message a reply or forward answered, in that message's own
  // account, so the flag lands on shared and group mail too (#281).
  const markOriginal = async (emailId: string, keyword: '$answered' | '$forwarded', source: EmailWriteSource | undefined) => {
    if (!client) return;
    try {
      await useEmailStore.getState().markEmailKeyword(client, emailId, keyword, source);
    } catch (e) {
      debug.error(`Failed to set ${keyword} keyword:`, e);
    }
  };
  // What waits for a reply to really go (mail-p2-8): `answer` (the flag),
  // then "Archive after replying". Before the scheduled return, so a delayed
  // send is flagged too (#985); in its Undo window it waits with the send.
  const settleReply = async (
    result: SendEmailResult,
    answer: () => Promise<void>,
    archivePlan: ArchiveAfterReply | null,
    origin: HeldSendExtras['origin'],
  ) => {
    // Kept in the offline outbox: the reply hasn't gone, so the original stays.
    if (archivePlan && result.queued) toast.info(t('email_composer.archive_after_reply_queued'));
    const settle = async () => {
      await answer();
      if (archivePlan && !result.queued) await archiveAfterReply(archivePlan);
    };
    if (!holdSend(result, { answer: settle, origin })) await settle();
  };
  // The answered message's own conversation, read again by the login and
  // account the reply was written to (refreshRepliedThread), so it shows the reply.
  const refreshAnsweredConversation = async (emailId: string | undefined, source: EmailWriteSource | undefined) => {
    if (!emailId || !client) return;
    try {
      await refreshRepliedThread(emailId, source, client);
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
    const openNow = useEmailStore.getState().selectedEmail;
    const reopen = async (emailId: string): Promise<boolean> => {
      if (openNow?.id === emailId) return true;
      const listed = useEmailStore.getState().emails.find((e) => e.id === emailId);
      if (!listed) return false;
      return (await openEmail(listed)) === 'opened';
    };
    if (origin.kind === 'quick-reply') {
      if (!(await reopen(origin.emailId))) return false;
      // Back in the quick reply box, so the draft the server made of it goes.
      try {
        await undoClient.deleteEmail(restored.id, pending.submissionAccountId);
      } catch (error) {
        debug.error('Undid a quick reply, but removing its draft failed:', error);
      }
      useQuickReplyRestoreStore.getState().restore(origin.emailId, origin.text);
      return true;
    }
    const state: ComposerDraftData = {
      ...origin.state,
      draftId: restored.id,
      draftAccountId: pending.submissionAccountId,
      draftLocalAccountId: undoLogin,
    };
    // A reply docks under its message again; with that message gone from
    // view it opens in the pane, still as a reply.
    if (origin.sourceEmailId && state.mode !== 'compose' && !(await reopen(origin.sourceEmailId))) selectEmail(null);
    openFreshComposer(state.mode, { draft: state });
    return true;
  };

  useEffect(() => {
    if (!pendingUndoSend || !client) return;
    if (lastUndoToastSubmissionRef.current === pendingUndoSend.submissionId) return;

    lastUndoToastSubmissionRef.current = pendingUndoSend.submissionId;
    const pending = pendingUndoSend;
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
    const remainingMs = Date.parse(pending.sendAt) - shownAt;
    const isUndoWindow = Number.isFinite(remainingMs) && remainingMs <= 120_000;
    const undoDurationMs = isUndoWindow
      ? Math.max(undoEndsAt(Date.parse(pending.sendAt), shownAt, sendDelaySeconds) - shownAt, 1000)
      : Math.max(sendDelaySeconds, 8) * 1000;

    // A message scheduled for later says when it goes, and offers Cancel
    // where a send-delay window offers Undo send.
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
                  const result = await undoClient.rescheduleEmailSubmission(
                    pending.submissionId,
                    pending.emailId!,
                    pending.identityId!,
                    new Date(Date.now() + 1000).toISOString(),
                    // Shared-identity sends live in the shared account (#874).
                    pending.submissionAccountId,
                  );
                  clearPendingUndoSend();
                  releaseHeldSend(pending.submissionId);
                  // The recipients are checked again for the release.
                  const refused = partlyRefusedWarning(result, tComposer);
                  if (refused) toast.warning(refused);
                  releaseAnnouncedSend(pending.submissionId);
                  if (isScheduledView) await fetchScheduledEmails(client);
                } catch (error) {
                  console.error('Failed to send now:', error);
                  // The original was put back under a new id: show the undo
                  // toast again for that one so Undo still cancels it.
                  if (error instanceof RescheduleRestoredError) {
                    const current = useEmailStore.getState().pendingUndoSend;
                    if (current?.submissionId === pending.submissionId) {
                      useEmailStore.setState({ pendingUndoSend: { ...current, submissionId: error.restoredSubmissionId, sendAt: error.restoredSendAt || current.sendAt } });
                    }
                  }
                  const { title, message } = rescheduleFailureToast(error, tViewer, tComposer, scheduledTime(pending.sendAt));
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
            let restored: Awaited<ReturnType<typeof cancelUndoSend>>;
            try {
              restored = await cancelUndoSend(undoClient, pending);
            } catch (error) {
              console.error('Failed to undo scheduled send:', error);
              toastCancelFailure(error, t('email_viewer.undo_send_failed'));
              return;
            }
            // The send is undone; opening the draft or refreshing the list
            // failing is no reason to say otherwise.
            const held = heldSendsRef.current.get(pending.submissionId);
            heldSendsRef.current.delete(pending.submissionId);
            dropEcho(pending.emailId);
            try {
              // Never left the server: plugins don't hear about it.
              cancelAnnouncedSend(pending.submissionId);
              if (!pending.isSmime && await restoreUndoneSend(held, restored, pending, undoLogin, undoClient)) {
                // Back where it was written.
              } else if (restored && !pending.isSmime) {
                // Back in the Drafts of the account it was sent from, through
                // the login that sent it.
                await handleEditDraft(restored, { accountId: pending.submissionAccountId, localAccountId: undoLogin });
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
      runUndoSendCountdown(undoToastId, {
        sendAt: Date.parse(pending.sendAt),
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
      const current = useEmailStore.getState().pendingUndoSend;
      if (current?.submissionId === pending.submissionId) {
        clearPendingUndoSend();
      }
    }, undoDurationMs);
    // Not scheduled mail: Scheduled leaves it out, and asks again once the
    // server let it go (compose-p3-9). Not undone with the effect: clearing
    // the pending undo above re-runs this effect before the release.
    if (isUndoWindow) {
      useEmailStore.getState().noteUndoHold(client, pending.submissionId, pending.sendAt);
    }

    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cancelUndoSend, clearPendingUndoSend, client, fetchScheduledEmails, isScheduledView, pendingUndoSend?.submissionId, sendDelaySeconds, t, tComposer, tViewer]);

  const handleEmailSend = async (data: ComposerMessage & { composerId?: string; fileInMailboxId?: string }, composerState?: ComposerDraftData) => {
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
    if (isMobile && !useEmailStore.getState().selectedEmail) setActiveView('list');
    const progress = startSendProgress({
      sending: t('compose_send.sending'),
      sent: t('compose_send.sent'),
      view: t('compose_send.view'),
    });

    try {
      const effectiveMode = pendingDraft?.mode ?? composerMode;
      const originalEmailId = answeredEmailId;

      const result = await sendComposerMessage(sendEmail, sendClient, data);
      submitted = true;
      announceSent(result, data);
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
      if (isMobile && !useEmailStore.getState().selectedEmail) setActiveView('list');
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
      const markAnswered = async () => {
        if (!originalEmailId || !(effectiveMode === 'reply' || effectiveMode === 'replyAll' || effectiveMode === 'forward')) return;
        await markOriginal(originalEmailId, effectiveMode === 'forward' ? '$forwarded' : '$answered', answeredSource);
      };
      // "File in folder": the reply goes into the folder too, and the
      // original moves there. Like the flag, only once the message has gone.
      const fileFolder = data.fileInMailboxId ? composerFileTargets?.find(m => m.id === data.fileInMailboxId) : undefined;
      const fileWithOriginal = async () => {
        if (!fileFolder || !originalEmailId) return;
        const auth = useAuthStore.getState();
        const originalLogin = answeredSource?.clientAccountId ?? auth.activeAccountId ?? undefined;
        const originalClient = clientForLogin(answeredSource?.clientAccountId, client);
        if (!originalClient) return;
        const originalAccountId = answeredSource?.accountId && answeredSource.accountId !== originalClient.getAccountId()
          ? answeredSource.accountId : undefined;
        const sendLogin = data.localAccountId ?? auth.activeAccountId ?? undefined;
        const sourceRow = composerSourceEmail?.id === originalEmailId ? composerSourceEmail : null;
        const filed = await fileReplyWithOriginal({
          folder: fileFolder,
          client: originalClient,
          accountId: originalAccountId,
          reply: result.emailId ? { id: result.emailId, accountId: result.emailAccountId, sameLogin: sendLogin === originalLogin } : undefined,
          moveOriginal: async () => {
            const store = useEmailStore.getState();
            const key = sourceRow ? emailKeyFor(sourceRow) : undefined;
            // In the list on screen: moved like any other move, so the row goes
            // and plugins hear of it. Otherwise straight by its id.
            if (store.emails.some(e => (key ? emailKeyFor(e) === key : e.id === originalEmailId))) {
              return store.moveToMailboxCrossAware(client, originalEmailId, fileFolder.id, key);
            }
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
      await settleReply(result, async () => {
        await markAnswered();
        await fileWithOriginal();
      }, archivePlan, composerState ? { kind: 'composer', state: composerState, sourceEmailId: originalEmailId } : undefined);
      if (effectiveMode === 'reply' || effectiveMode === 'replyAll') {
        const replied = composerSourceEmail?.id === originalEmailId ? composerSourceEmail : null;
        echoSentReply(replied, {
          emailId: result.emailId, to: data.to, cc: data.cc, subject: data.subject, text: data.body,
          fromEmail: data.fromEmail, fromName: data.fromName,
        });
      }

      if (result.scheduled) {
        await refreshScheduledMetadata(client);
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

  const handleDiscardDraft = async (draftId: string, draft?: { accountId?: string; localAccountId?: string }) => {
    if (!client) return;
    await discardSavedDraft(draftId, draft, client, () => toast.error(t('email_composer.discard_signed_out')));
  };

  // Before an automatic sign-out: the typed quick reply is kept as a draft.
  const handleSaveQuickReplyDraft = async (body: string, extra?: { identityId?: string }) => {
    if (!client || !selectedEmail) return;
    await saveQuickReplyDraft({
      client, email: selectedEmail, identities, body, replyPrefix: t('email_composer.prefix.reply'),
      pluginIdentityId: extra?.identityId,
    });
  };

  // Resolves true once the reply went out (or was scheduled), false when it
  // stopped before sending, so the quick-reply box keeps the text.
  const handleQuickReply = async (body: string, extra?: { composerId?: string; identityId?: string }): Promise<boolean> => {
    if (!client || !selectedEmail) return false;

    // The quick reply sends through the active login, from its identities.
    // A message of another login (a row of the unified inbox, that login's
    // folder in the Pro sidebar) is answered in the full composer with the
    // typed text, where the From address shows which login it leaves from;
    // a login without a connection sends nothing and the text stays here.
    const messageLogin = readerLoginOf(selectedEmail);
    if (messageLogin && messageLogin !== activeAccountId) {
      if (!loginClientOf(messageLogin)) {
        toast.error(t('notifications.error_sending'), t('notifications.not_connected'));
        return false;
      }
      await handleReply(body);
      return true;
    }

    // Quick reply follows the composer's addressing rules and sends from the
    // address the message was delivered to (lib/outgoing/quick-reply-envelope.ts),
    // or the one a plugin picked, which the box shows.
    const { recipients, sendingIdentity, primaryIdentity } = quickReplyEnvelope(selectedEmail, identities, extra?.identityId);
    if (recipients.length === 0) {
      throw new Error("No sender email found");
    }
    const headerFromEmail = sendingIdentity?.email;
    const headerFromName = sendingIdentity?.name || undefined;

    // Alias and shared identities frequently carry no signature of their own,
    // so fall back to the primary's - the composer does the same
    // (`signatureIdentity`). Without it, quick-replying from a shared mailbox
    // silently drops the user's signature.
    const signatureIdentity = (sendingIdentity?.htmlSignature || sendingIdentity?.textSignature)
      ? sendingIdentity
      : primaryIdentity;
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
      return true;
    }
    if (quickLabel.missing) {
      toast.info(t('classification.quick_reply_needs_label'));
      await handleReply(body);
      return true;
    }

    // The same warnings, checks and finalisers as the composer's send
    // (lib/outgoing/send-pipeline.ts): a quick reply is no way around them.
    const settings = useSettingsStore.getState();
    const askBeforeQuickReply = (question: QuickReplyQuestion) => {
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
    const originalSource = emailWriteSource(selectedEmail, client);
    const sendDelaySeconds = useSettingsStore.getState().sendDelaySeconds;
    let delayedUntil: string | undefined;
    if (sendDelaySeconds > 0) {
      if (!client.hasDelayedSend()) {
        // As in the composer: only a delay the user picked asks.
        const confirmed = !useSettingsStore.getState().explicitSettings.includes('sendDelaySeconds') || await confirmDialog({
          title: t('email_composer.send_delay_unsupported_title'),
          message: t('email_composer.send_delay_unsupported_confirm'),
          confirmText: t('email_composer.send'),
        });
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
      confirm: message => confirmDialog({
        title: t('email_composer.send_confirm.title'), message, confirmText: t('email_composer.send'),
      }),
    })) return false;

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
      { ...(labelled.labelHeaders ? { labelHeaders: labelled.labelHeaders } : {}), outbox: true },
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
    await settleReply(result, () => markOriginal(originalEmailId, '$answered', originalSource), archivePlan,
      { kind: 'quick-reply', emailId: originalEmailId, text: body });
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
