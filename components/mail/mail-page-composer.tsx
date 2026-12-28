"use client";

import { ErrorBoundary, ComposerErrorFallback } from "@/components/error";
import { resolveComposeAccountEmail } from "@/lib/reply-identity";
import { useAccountStore } from "@/stores/account-store";
import { type IJMAPClient } from "@/lib/jmap/client-interface";
import { type Mailbox, type Email, type Attachment, type EmailAddress } from "@/lib/jmap/types";
import { draftLoginIsHere, type ComposerMode } from "@/components/mail/use-composer-session";
import { keepRescuedDraft } from "@/lib/popout/rescued-drafts";
import { type ComposerDraftData } from "@/components/email/email-composer";
import { type ComposePrefill } from "@/lib/plugin-compose-gate";
import { type ComposerMessage } from "@/lib/outgoing/send-composer-message";
import { type ActiveView } from "@/stores/ui-store";
import { type QuoteHeader } from "@/lib/plugin-types";
import dynamic from "next/dynamic";
import type { StoreGet } from "@/stores/email/types";

// The composer (the entire TipTap/ProseMirror stack) stays out of the route's
// critical chunk as the viewer does, and is preloaded with it.
const EmailComposer = dynamic(
  () => import("@/components/email/email-composer").then((m) => m.EmailComposer),
  { ssr: false }
);

export interface MailComposerProps {
  activeAccountId: string | null;
  answeredEmailId: string | undefined;
  clearComposer: () => void;
  client: IJMAPClient | null;
  closeOpenComposer: () => Promise<void>;
  composerDraftText: string;
  composerFileTargets: Mailbox[] | undefined;
  composerHost: "pane" | "inline" | "window" | "dock";
  composerHostRef: React.RefObject<string>;
  composerInitialFiles: File[] | null;
  composerMode: ComposerMode;
  composerPopOut: (login: string | null, composeFromAccountEmail?: string) => { cancel: () => void; handOver: (state: ComposerDraftData) => Promise<boolean>; } | null;
  composerPrefill: ComposePrefill | null;
  composerRemount: number;
  composerRemountRef: React.RefObject<number>;
  composerRequestCloseRef: React.RefObject<((afterClose?: (() => void) | undefined) => void) | null>;
  composerSessionId: number;
  composerSessionRef: React.RefObject<number>;
  composerSourceEmail: Email | null;
  fetchScheduledEmails: (client: IJMAPClient) => Promise<void>;
  forgetDiscardingDraft: (draftId: string) => void;
  handleDiscardDraft: (draftId: string, draft?: { accountId?: string | undefined; localAccountId?: string | undefined; } | undefined) => Promise<void>;
  handleEmailSend: (data: ComposerMessage, composerState?: ComposerDraftData | undefined) => Promise<false | undefined>;
  handleForward: (email?: Email | null) => Promise<void>;
  inlineComposerReplyTo: { from?: { email?: string | undefined; name?: string | undefined; }[] | undefined; replyToAddresses?: { email?: string | undefined; name?: string | undefined; }[] | undefined; to?: { email?: string | undefined; name?: string | undefined; }[] | undefined; cc?: { email?: string | undefined; name?: string | undefined; }[] | undefined; bcc?: { email?: string | undefined; name?: string | undefined; }[] | undefined; deliveredTo?: string[] | undefined; sharedMailboxEmail?: string | undefined; subject?: string | undefined; body?: string | undefined; htmlBody?: string | undefined; receivedAt?: string | undefined; accountId?: string | undefined; sourceAccountId?: string | undefined; sourceClientAccountId?: string | undefined; attachments?: { blobId: string; name?: string | undefined; type: string; size: number; cid?: string | undefined; disposition?: string | undefined; sourceAccountId?: string | undefined; }[] | undefined; messageId?: string | undefined; inReplyTo?: string[] | undefined; references?: string[] | undefined; quoteHeaderHtml?: string | undefined; quoteHeaderText?: string | undefined; quoteWrapInBlockquote?: boolean | undefined; headers?: Record<string, string | string[]> | undefined; phishingMarked?: boolean | undefined; originalFrom?: { email?: string | undefined; name?: string | undefined; }[] | undefined; keywords?: Record<string, boolean> | undefined; tags?: string[] | undefined; } | { receivedAt: string; accountId: string | undefined; sourceAccountId: string | undefined; sourceClientAccountId: string | undefined; attachments: Attachment[] | undefined; messageId: string | undefined; inReplyTo: string[] | undefined; references: string[] | undefined; keywords: Record<string, boolean>; headers: Record<string, string | string[]> | undefined; quoteHeaderHtml: string | undefined; quoteHeaderText: string | undefined; quoteWrapInBlockquote: boolean | undefined; body: string; htmlBody?: string | undefined; from: EmailAddress[] | undefined; replyToAddresses: EmailAddress[] | undefined; to: EmailAddress[] | undefined; cc: EmailAddress[] | undefined; bcc: EmailAddress[] | undefined; deliveredTo: string[]; sharedMailboxEmail: string | undefined; subject: string | undefined; phishingMarked: boolean; } | undefined;
  isEmbedded: boolean;
  isMobile: boolean;
  isScheduledView: boolean;
  mailboxes: Mailbox[];
  noteDiscardingDraft: (draftId: string) => void;
  openFreshComposer: (mode: ComposerMode, start?: { draft?: ComposerDraftData | undefined; draftText?: string | undefined; }) => void;
  pendingDraft: ComposerDraftData | null;
  popoutsOn: boolean;
  refreshScheduledMetadata: (client: IJMAPClient) => Promise<void>;
  revealComposer: (mode?: ComposerMode | undefined) => void;
  /** Looks for the reply draft of a message again, now if it is open. */
  scanReplyDrafts: (answered: string | undefined) => void;
  selectedEmail: Email | null;
  selectedMailbox: string;
  setActiveView: (view: ActiveView) => void;
  setComposerMode: React.Dispatch<React.SetStateAction<ComposerMode>>;
  setComposerPrefill: React.Dispatch<React.SetStateAction<ComposePrefill | null>>;
  setComposerQuoteHeader: React.Dispatch<React.SetStateAction<QuoteHeader | null>>;
  setComposerRemount: React.Dispatch<React.SetStateAction<number>>;
  setPendingDraft: React.Dispatch<React.SetStateAction<ComposerDraftData | null>>;
  setShowComposer: React.Dispatch<React.SetStateAction<boolean>>;
  showComposerRef: React.RefObject<boolean>;
  suppressComposerStateSaveSessionRef: React.RefObject<number | null>;
  viewingAccountId: string | null;
  /** The page is going away: the message goes on in a Pro tab. False when it stays here. */
  carryToTab: (state: ComposerDraftData) => boolean;
  /** The mail page is going, and no compose tab took the message over. */
  hostGone: () => boolean;
  /** Puts a draft waiting under "Continue draft" behind the next one. */
  keepWaitingDraft: () => void;
  openInTab: () => { cancel: () => void; handOver: (state: ComposerDraftData) => Promise<boolean>; } | null;
}

/**
 * The composer as the mail page hosts it: in the reading pane, docked under
 * the message it answers, inline in a Mountain View conversation or in its
 * compose window.
 */
export function renderMailComposer(get: StoreGet, {
  activeAccountId, answeredEmailId, clearComposer, client, closeOpenComposer,
  composerDraftText, composerFileTargets, composerHost, composerHostRef, composerInitialFiles, composerMode,
  composerPopOut, composerPrefill, composerRemount, composerRemountRef, composerRequestCloseRef,
  composerSessionId, composerSessionRef, composerSourceEmail, fetchScheduledEmails, forgetDiscardingDraft,
  handleDiscardDraft, handleEmailSend, handleForward, inlineComposerReplyTo, isEmbedded, isMobile,
  isScheduledView, mailboxes, noteDiscardingDraft, openFreshComposer, pendingDraft, popoutsOn,
  refreshScheduledMetadata, revealComposer, scanReplyDrafts, selectedEmail, selectedMailbox, setActiveView,
  setComposerMode, setComposerPrefill, setComposerQuoteHeader, setComposerRemount, setPendingDraft,
  setShowComposer, showComposerRef, suppressComposerStateSaveSessionRef, viewingAccountId, carryToTab, hostGone, keepWaitingDraft, openInTab,
}: MailComposerProps) {
  return (
    <ErrorBoundary
      fallback={ComposerErrorFallback}
      onReset={() => {
        setShowComposer(false);
        setComposerMode('compose');
        setComposerQuoteHeader(null);
      }}
    >
      <EmailComposer
        key={`${composerSessionId}:${composerRemount}`}
        mode={pendingDraft?.mode ?? composerMode}
        composeFromAccountEmail={resolveComposeAccountEmail(
          mailboxes,
          selectedMailbox,
          useAccountStore
            .getState()
            .getAccountById(viewingAccountId ?? activeAccountId ?? '')?.email,
        )}
        replyTo={inlineComposerReplyTo}
        initialDraftText={composerDraftText}
        initialData={pendingDraft}
        prefill={composerPrefill}
        initialFiles={composerInitialFiles}
        sessionKey={`inline-${composerSessionId}`}
        docked={composerHost === 'dock'}
        // The docked reply's kind menu: Forward opens a forward of the message it answers.
        onSwitchToForward={composerHost === 'dock' && composerSourceEmail ? () => {
          void (composerSourceEmail.id === selectedEmail?.id ? handleForward() : handleForward(composerSourceEmail));
        } : undefined}
        sourceEmailId={answeredEmailId}
        fileTargets={composerFileTargets}
        onSaveState={(data) => {
          // A composer whose session another one has replaced: its state
          // belongs to no composer on screen. Taken as the new session's,
          // it turned a new message into the old reply and moved it between
          // the dock and the pane for ever (React error 185, compose-p2-1).
          // Whatever opens a composer closes the old one first, which saves it.
          if (composerSessionRef.current !== composerSessionId) return;
          // A recovery remount supersedes the stand-in in the new host.
          // Empty snapshots are still valid from the current owner.
          if (composerRemountRef.current !== composerRemount) return;
          setComposerPrefill(null);
          if (suppressComposerStateSaveSessionRef.current === composerSessionId) {
            suppressComposerStateSaveSessionRef.current = null;
            return;
          }
          // Closed before anything was written, by a window taking the message
          // over ("Always write messages in a new window"): nothing to continue.
          if (data.unedited && !data.draftId && !showComposerRef.current) return;
          if (carryToTab(data)) return;
          // Still open in another host: the one mounted there started before
          // these edits arrived. The composer calls the handler of its first
          // render, so composerHost is the host this instance lived in.
          if (showComposerRef.current && composerHostRef.current !== composerHost) {
            // Relinquish ownership now, before the stand-in's cleanup (including
            // Strict Mode's effect replay) can replace the snapshot below.
            composerRemountRef.current += 1;
            setComposerRemount(composerRemountRef.current);
          }
          setPendingDraft(data);
        }}
        hostGone={hostGone}
        onSend={async (data, state) => {
          const outcome = await handleEmailSend(data, state);
          // Refused: nothing went, and the composer keeps the message as it was.
          if (outcome === false) return outcome;
          // Closed since Send, so a waiting draft may be back in its slot: that one stays.
          setPendingDraft((current) => (current?.unsaved ? current : null));
          setComposerPrefill(null);
          scanReplyDrafts(answeredEmailId);
          return outcome;
        }}
        onSendFailed={(state) => {
          if (!draftLoginIsHere(state)) {
            keepRescuedDraft(state);
            return;
          }
          keepWaitingDraft();
          setPendingDraft(state);
          revealComposer();
        }}
        onScheduledSendCreated={async () => {
          if (client) {
            await refreshScheduledMetadata(client);
            if (isScheduledView) await fetchScheduledEmails(client);
          }
          setShowComposer(false);
          setPendingDraft(null);
          if (isMobile && !get().selectedEmail) setActiveView('list');
        }}
        onClose={() => {
          clearComposer();
          if (isMobile) setActiveView('list');
        }}
        requestCloseRef={composerRequestCloseRef}
        onDiscardDraft={(draftId, draft) => {
          // Once it is gone, the card under its message goes too (compose-p3-2).
          void handleDiscardDraft(draftId, draft).finally(() => {
            forgetDiscardingDraft(draftId);
            scanReplyDrafts(answeredEmailId);
          });
          // The bin and the toasts' Discard delete once their Undo is over,
          // when another composer may be open or another draft wait: it stays.
          if (composerSessionRef.current === composerSessionId) {
            setPendingDraft((current) => (current?.unsaved && current.draftId !== draftId ? current : null));
          }
        }}
        onDiscardStarted={noteDiscardingDraft}
        onRestoreDiscarded={(data) => {
          if (data.draftId) forgetDiscardingDraft(data.draftId);
          void closeOpenComposer().then(() => {
            openFreshComposer(data.mode, { draft: data });
          });
        }}
        popOut={popoutsOn ? composerPopOut : undefined}
        openInTab={isEmbedded ? openInTab : undefined}
      />
    </ErrorBoundary>
  );
}
