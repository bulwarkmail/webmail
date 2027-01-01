"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { EmailComposer, type ComposerDraftData, type ComposerRequestClose } from "@/components/email/email-composer";
import { ErrorBoundary, ComposerErrorFallback } from "@/components/error";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { useAccountStore } from "@/stores/account-store";
import { resolveComposeAccountEmail } from "@/lib/reply-identity";
import { toast } from "@/stores/toast-store";
import { useProTabStore, registerProTabCloseInterceptor, type ProComposeTabData } from "@/stores/pro-tab-store";
import { planArchiveAfterReply } from "@/lib/archive-after-reply";
import { markAnsweredByDraft, markOriginal, replyAnswer, replyKeyword, useReplySettlement } from "@/lib/outgoing/held-sends";
import { refreshRepliedThread } from "@/lib/replied-thread";
import { formatRejectedRecipients } from "@/lib/jmap/email-submission";
import { announceSent } from "@/lib/plugin-after-send";
import { sendComposerMessage } from "@/lib/outgoing/send-composer-message";
import { clientForLogin } from "@/lib/login-client";
import { discardSavedDraft } from "@/lib/compose/discard-saved-draft";
import { usePopoutsAvailable } from "@/hooks/use-popouts-available";
import { openComposerWindow } from "@/lib/popout/open";
import { Button } from "@/components/ui/button";
import { useSavedDraft } from "@/hooks/use-saved-draft";
import type { OpenDraft } from "@/lib/desktop/window-restore";
import { canClaim, claimDraft } from "@/lib/tab-claim";
import { registerComposerPopOut } from "@/components/pro/pro-tab-windows";

interface ProComposeTabBodyProps {
  tabId: string;
  /** What the composer starts from. Absent after a reload: then `draft` is read again. */
  data?: ProComposeTabData;
  draft?: OpenDraft;
  /** A reply under the message of this tab, which stays when the reply goes. */
  docked?: boolean;
  /** Set to what closes the composer, with its question about unsaved text, and what comes after. */
  closeRef?: CloseRef;
}

export type CloseRef = React.RefObject<ComposerRequestClose | null>;

/** Ends the composer's place: its tab, or the dock in a message's tab. */
function useEndComposer(docked: boolean | undefined): (tabId: string) => void {
  const closeTab = useProTabStore((s) => s.closeTab);
  const undockReply = useProTabStore((s) => s.undockReply);
  return docked ? undockReply : closeTab;
}

/**
 * A compose tab. Its text lives in the composer and, saved, in Drafts; the stored tab
 * only names the draft. So after a reload the tab reads that draft and goes on with it,
 * unless it was sent or deleted meanwhile or another window has it: then it closes. A
 * draft the user opens here while another window has it says so instead.
 */
export function ProComposeTabBody({ tabId, data, draft, docked, closeRef }: ProComposeTabBodyProps) {
  const closeTab = useEndComposer(docked);
  // The draft this tab starts on, decided once. None for a new message, nor for text the
  // server doesn't have yet: that is here and nowhere else.
  const [start] = useState<{ on: OpenDraft; cameBack: boolean } | null>(() => {
    if (!canClaim()) return null;
    if (!data) return draft ? { on: draft, cameBack: true } : null;
    const opening = data.initialData;
    return opening?.draftId && !opening.unsaved
      ? { on: { draftId: opening.draftId, localAccountId: opening.draftLocalAccountId }, cameBack: false }
      : null;
  });
  const [held, setHeld] = useState<"asking" | "here" | "elsewhere">(start ? "asking" : "here");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!start) return;
    let gone = false;
    const { claimed, release } = claimDraft(start.on);
    void claimed.then((ok) => {
      if (gone) return;
      if (ok) setHeld("here");
      else if (start.cameBack) closeTab(tabId);
      else setHeld("elsewhere");
    });
    return () => {
      gone = true;
      release();
    };
  }, [tabId, start, attempt, closeTab]);

  if (held === "elsewhere") return <DraftElsewhere onRetry={() => { setHeld("asking"); setAttempt((n) => n + 1); }} />;
  if (held === "asking") return <ComposeTabSkeleton />;
  if (data) return <ComposeTab tabId={tabId} data={data} docked={docked} closeRef={closeRef} />;
  if (!draft) return <ComposeTabSkeleton />;
  return <RestoredComposeTab tabId={tabId} draft={draft} docked={docked} />;
}

function ComposeTabSkeleton() {
  return <div className="h-full w-full bg-background" aria-busy="true" data-testid="pro-compose-restoring" />;
}

function ComposeTabNotice({ title, body, onRetry }: { title: string; body: string; onRetry: () => void }) {
  const tRestore = useTranslations("desktopUi.restore");
  return (
    <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 bg-background p-6 text-center">
      <p className="text-base font-medium text-foreground">{title}</p>
      <p className="max-w-md text-sm text-muted-foreground">{body}</p>
      <Button onClick={onRetry}>{tRestore("try_again")}</Button>
    </div>
  );
}

function DraftElsewhere({ onRetry }: { onRetry: () => void }) {
  const tTabs = useTranslations("pro_tabs");
  return <ComposeTabNotice title={tTabs("draft_elsewhere_title")} body={tTabs("draft_elsewhere_body")} onRetry={onRetry} />;
}

function RestoredComposeTab({ tabId, draft, docked }: { tabId: string; draft: OpenDraft; docked?: boolean }) {
  const tRestore = useTranslations("desktopUi.restore");
  const tComposer = useTranslations("email_composer");
  const closeTab = useEndComposer(docked);
  const restoreComposeTab = useProTabStore((s) => s.restoreComposeTab);
  const { failed, retry } = useSavedDraft(draft, {
    onReady: (initialData) => restoreComposeTab(tabId, {
      sessionId: Date.now(),
      mode: "compose",
      initialData,
      title: initialData.subject.trim() || tComposer("new_message"),
    }),
    onGone: () => closeTab(tabId),
  });
  if (!failed) return <ComposeTabSkeleton />;
  return <ComposeTabNotice title={tRestore("unavailable_title")} body={tRestore("unavailable_body")} onRetry={retry} />;
}

/**
 * Renders a standalone `<EmailComposer />` inside its own Pro tab. Sending,
 * draft autosave, and discard all flow through the shared `email-store`, so
 * the result is identical to composing inline in the mail page - the
 * composer is just hosted in its own tab instead of in the right pane.
 */
function ComposeTab({ tabId, data, docked, closeRef }: { tabId: string; data: ProComposeTabData; docked?: boolean; closeRef?: CloseRef }) {
  const t = useTranslations();
  const settleReply = useReplySettlement();
  const client = useAuthStore((s) => s.client);
  const sendEmail = useEmailStore((s) => s.sendEmail);
  const refreshCurrentMailbox = useEmailStore((s) => s.refreshCurrentMailbox);
  const fetchScheduledEmails = useEmailStore((s) => s.fetchScheduledEmails);
  const refreshScheduledMetadata = useEmailStore((s) => s.refreshScheduledMetadata);
  const isScheduledView = useEmailStore((s) => s.isScheduledView);
  const closeTab = useEndComposer(docked);
  const updateTabTitle = useProTabStore((s) => s.updateTabTitle);
  const updateComposeDraft = useProTabStore((s) => s.updateComposeDraft);

  // Keep stable references for the callbacks below so the composer's
  // `key={sessionId}` doesn't churn.
  const tabIdRef = useRef(tabId);
  tabIdRef.current = tabId;

  // Set by the composer to its dirty-aware close handler. Lets the Pro tab
  // bar's "X" route through the same "Save or discard draft?" guard.
  const ownCloseRef: CloseRef = useRef(null);
  const requestCloseRef = closeRef ?? ownCloseRef;

  const handleScheduledSendCreated = useCallback(async () => {
    if (client) {
      await refreshScheduledMetadata(client);
      if (isScheduledView) await fetchScheduledEmails(client);
    }
    closeTab(tabIdRef.current);
  }, [client, refreshScheduledMetadata, isScheduledView, fetchScheduledEmails, closeTab]);

  const handleSend = useCallback(async (sendData: Parameters<NonNullable<React.ComponentProps<typeof EmailComposer>['onSend']>>[0]) => {
    // Nothing is sent: the composer keeps what only goes once the mail is out.
    if (!client) return false;
    // The Pro From dropdown lists identities from every connected account, so
    // the chosen identity may belong to a different account than the active
    // one. Submit through that account's own client - the identity id is only
    // valid on its own server, and submitting on the active account's session
    // makes the server sign with the wrong DKIM key (#461). The draft was
    // already saved against the same account by the composer.
    const sendClient = clientForLogin(sendData.localAccountId, client);
    // That login has no client: nothing leaves through another login, which
    // would send it as its own user. The composer keeps the message.
    if (!sendClient) {
      toast.error(t('notifications.error_sending'), t('notifications.not_connected'));
      return false;
    }
    // See the inline composer's handleEmailSend: a resolved onSend tells the
    // composer the message is gone and it clears itself, so a genuine send
    // failure has to propagate rather than be logged away (#702).
    let submitted = false;
    try {
      // The composer's whole options, as the mail page passes them: the tab
      // used to send without priority, read receipt, DSN, REQUIRETLS, plugin
      // headers and the classification label.
      const mode = data.initialData?.mode ?? data.mode;
      const answers = replyAnswer(data.sourceEmailId ?? undefined, mode, data.sourceEmailSource ?? undefined) ?? sendData.answers;
      const result = await sendComposerMessage(sendEmail, sendClient, { ...sendData, answers });
      submitted = true;
      if (result.filingError) {
        // The mail went out, but filing it to Sent or removing the old draft
        // was refused: a stale draft row is no failed send to send again (#592).
        toast.warning(t('email_composer.send_filing_warning'));
      }
      if (result.rejectedRecipients?.length) {
        // As in the inline composer: nothing else would say who never gets it (#1123).
        toast.warning(t('email_composer.send_some_recipients_rejected'), {
          message: formatRejectedRecipients(result.rejectedRecipients),
          duration: 15000,
        });
      }
      announceSent(result, sendData, sendClient);

      const keyword = replyKeyword(mode);
      const original = data.sourceEmailId;
      if (original && keyword) {
        const source = data.sourceEmailSource ?? undefined;
        const archive = planArchiveAfterReply({
          mode,
          email: null,
          emailId: original,
          client: clientForLogin(source?.clientAccountId, client),
          accountId: source?.accountId,
        });
        await settleReply(sendClient, result, () => markOriginal(client, original, keyword, source, result),
          archive && (async () => {
            // The tab can outlive the original row. Resolve its conversation
            // only after Undo, in the account the message came from.
            const [row] = await archive.client.getEmailFields([original], ['id', 'threadId', 'keywords']);
            if (!row || (row.keywords as Record<string, boolean> | undefined)?.$draft) return null;
            return { ...archive, threadId: typeof row.threadId === 'string' ? row.threadId : undefined };
          }), undefined, answers);
      } else if (sendData.answers || sendData.inReplyTo?.length) {
        await settleReply(
          sendClient,
          result,
          () => markAnsweredByDraft(client, sendClient, result, sendData),
          null,
          undefined,
          answers,
        );
      }

      if (result.scheduled) {
        await handleScheduledSendCreated();
        return;
      }

      // Refresh the currently-active mail list so the new sent message /
      // updated keyword status shows up.
      await refreshCurrentMailbox(client);
      // Re-fetch the replied thread's cross-folder data so the expanded
      // view shows the newly sent reply without collapsing.
      // The answered message's own conversation, read where that message
      // is: another row of the list with its id is another account's.
      if (data.sourceEmailId) await refreshRepliedThread(useEmailStore.getState, useEmailStore.setState, data.sourceEmailId, data.sourceEmailSource, client);
      closeTab(tabIdRef.current);
    } catch (error) {
      console.error('Failed to send email:', error);
      // Post-send bookkeeping failing is cosmetic; the mail is already out.
      if (!submitted) throw error;
      toast.error(t('notifications.error_sending'));
    }
  }, [client, sendEmail, closeTab, data.sourceEmailId, data.sourceEmailSource, data.mode, data.initialData?.mode, settleReply, t, handleScheduledSendCreated, refreshCurrentMailbox]);

  const handleClose = useCallback(() => {
    closeTab(tabIdRef.current);
  }, [closeTab]);

  // Register a close interceptor so closing the tab from the tab bar (the
  // "X" button or middle-click) goes through the composer's unsaved-changes
  // guard, mirroring the non-Pro inline composer.
  useEffect(() => {
    const id = tabIdRef.current;
    // A docked reply goes first, kept as a draft like any other, and then the message's tab.
    const after = docked ? () => useProTabStore.getState().closeTab(id) : undefined;
    return registerProTabCloseInterceptor(id, () => {
      if (requestCloseRef.current) {
        requestCloseRef.current(after);
      } else {
        closeTab(id);
        after?.();
      }
    });
  }, [closeTab, docked, requestCloseRef]);

  const handleDiscardDraft = useCallback(async (draftId: string, draft?: { accountId?: string; localAccountId?: string; blobId?: string }) => {
    if (!client) return;
    // As the mail page's discard: through the login the draft was saved with.
    await discardSavedDraft(draftId, draft, () => toast.error(t('email_composer.discard_signed_out')), () => toast.info(t('email_viewer.quick_reply_copy_in_drafts')));
  }, [client, t]);

  const noteComposeDraft = useProTabStore((s) => s.noteComposeDraft);
  const handleOpenDraft = useCallback((saved: OpenDraft) => {
    noteComposeDraft(tabIdRef.current, saved);
  }, [noteComposeDraft]);

  const noteComposeLogin = useProTabStore((s) => s.noteComposeLogin);
  const handleLogin = useCallback((login: string | null) => {
    noteComposeLogin(tabIdRef.current, login);
  }, [noteComposeLogin]);

  const handleSaveState = useCallback((state: ComposerDraftData) => {
    updateComposeDraft(tabIdRef.current, state);
  }, [updateComposeDraft]);

  // The tab's title is the subject as it is typed, so several open compose
  // tabs can be told apart. replyTo is no source for it: the mail tab fills
  // that in from the selected message for a new message too.
  const newMessageTitle = t('email_composer.new_message');
  const handleSubjectChange = useCallback((subject: string) => {
    if (!docked) updateTabTitle(tabIdRef.current, subject.trim() || newMessageTitle);
  }, [docked, updateTabTitle, newMessageTitle]);

  const popoutsOn = usePopoutsAvailable();
  const popOutRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!popoutsOn || docked) return;
    return registerComposerPopOut(tabIdRef.current, () => popOutRef.current?.());
  }, [popoutsOn, docked]);

  // Mirrors the standard shell (see the same prop in `components/mail/mail-app.tsx`).
  // Without it `mode === 'compose'` resolves `findComposeIdentityId(identities,
  // undefined)` -> null and every new message in the Pro shell defaults to the
  // account owner, even with a shared folder open. The Pro shell hoists every
  // "show composer" intent - including `mailto:` links - into a tab, so this
  // omission covered the whole compose surface there.
  //
  // Read once, at mount: this is "the mailbox the message was started from",
  // and the composer consumes it only while no identity has been picked yet.
  // A tab body stays mounted (hidden) for as long as the tab is open, so
  // subscribing to the mailbox list instead would re-render the composer - and
  // its editor - on every counter refresh for the rest of the tab's life.
  const [composeFromAccountEmail] = useState(() => {
    const { mailboxes, selectedMailbox, viewingAccountId } = useEmailStore.getState();
    const accountId = viewingAccountId ?? useAuthStore.getState().activeAccountId ?? '';
    return resolveComposeAccountEmail(
      mailboxes,
      selectedMailbox,
      useAccountStore.getState().getAccountById(accountId)?.email,
    );
  });

  const popOut = useCallback((login: string | null, startedFromEmail?: string) => {
    const target = openComposerWindow(login ?? useAuthStore.getState().activeAccountId);
    if (!target) return null;
    return {
      cancel: target.cancel,
      handOver: (state: ComposerDraftData) => target.handOver({
        mode: state.mode,
        replyTo: state.replyTo,
        initialData: state,
        sourceEmailId: data.sourceEmailId,
        sourceEmailSource: data.sourceEmailSource,
        composeFromAccountEmail: startedFromEmail,
      }),
    };
  }, [data.sourceEmailId, data.sourceEmailSource]);

  // "Open in tab" of a docked reply: it goes on in a tab of its own, with its text.
  const openInTab = useCallback(() => ({
    cancel: () => {},
    handOver: async (state: ComposerDraftData) => {
      useProTabStore.getState().openComposeTabHere({ ...data, sessionId: data.sessionId + 1, mode: state.mode, replyTo: state.replyTo, initialData: state, prefill: null, title: state.subject?.trim() || newMessageTitle });
      return true;
    },
  }), [data, newMessageTitle]);

  return (
    <div className="flex h-full w-full flex-col bg-background">
      <ErrorBoundary fallback={ComposerErrorFallback}>
        <EmailComposer
          key={data.sessionId}
          mode={data.initialData?.mode ?? data.mode}
          replyTo={data.replyTo}
          initialDraftText={data.initialDraftText}
          initialData={data.initialData}
          prefill={data.prefill}
          initialFiles={data.initialFiles}
          sessionKey={`pro-${tabId}-${data.sessionId}`}
          sourceEmailId={data.sourceEmailId ?? undefined}
          composeFromAccountEmail={composeFromAccountEmail}
          onSend={handleSend}
          onScheduledSendCreated={handleScheduledSendCreated}
          onClose={handleClose}
          requestCloseRef={requestCloseRef}
          onDiscardDraft={handleDiscardDraft}
          onSaveState={handleSaveState}
          onOpenDraft={handleOpenDraft}
          onLogin={handleLogin}
          popOut={popoutsOn ? popOut : undefined}
          popOutRef={popOutRef}
          openInTab={docked ? openInTab : undefined}
          docked={docked}
          onSubjectChange={handleSubjectChange}
          className="flex-1"
        />
      </ErrorBoundary>
    </div>
  );
}
