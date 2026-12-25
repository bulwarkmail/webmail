"use client";

import { useEffect, useRef } from "react";
import { resolveEmailBlobContext } from "@/stores/email/routing";
import { threadDrafts, findReplyDraft } from "@/lib/reply-drafts";
import { discardWithUndo } from "@/lib/compose/draft-close-toast";
import { type IJMAPClient } from "@/lib/jmap/client-interface";
import { type Email } from "@/lib/jmap/types";
import { type EmailBlobContext } from "@/stores/email/types";
import { type DraftSource } from "@/lib/draft-source";
import { type useTranslations } from "next-intl";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";

export interface ReplyDraftsInput {
  activeAccountId: string | null;
  client: IJMAPClient | null;
  conversationDraftsRef: React.RefObject<{ threadId: string; emailId: string; drafts: Email[]; } | null>;
  handleDiscardDraft: (draftId: string, draft?: { accountId?: string | undefined; localAccountId?: string | undefined; } | undefined) => Promise<void>;
  isMobile: boolean;
  isScheduledView: boolean;
  mvConversationResult: { emails: Email[]; source: EmailBlobContext; threadId: string; } | null;
  replyDraft: { emailId: string; draft: Email; source: DraftSource; } | null;
  replyDraftScan: { emailId: string; n: number; } | null;
  selectedEmail: Email | null;
  setReplyDraft: (next: React.SetStateAction<{ emailId: string; draft: Email; source: DraftSource; } | null>) => void;
  setReplyDraftScan: React.Dispatch<React.SetStateAction<{ emailId: string; n: number; } | null>>;
  showComposer: boolean;
  tComposeUx: ReturnType<typeof useTranslations<"compose_ux">>;
  viewTrashIds: () => Set<string>;
}

/**
 * The open message's reply draft (compose-p2-6): found in its conversation,
 * looked for again when a composer closes, and thrown away with Undo.
 */
export function useReplyDrafts({
  activeAccountId, client, conversationDraftsRef, handleDiscardDraft, isMobile, isScheduledView,
  mvConversationResult, replyDraft, replyDraftScan, selectedEmail, setReplyDraft, setReplyDraftScan,
  showComposer, tComposeUx, viewTrashIds,
}: ReplyDraftsInput) {
  const emailStore = useEmailStoreApi();
  // The open message's reply draft (compose-p2-6), also in Mountain View,
  // whose conversation leaves drafts out (#1937). Not on a phone, whose
  // conversation lists them.
  const replyDraftMessageIds = String(selectedEmail?.messageId ?? '');
  useEffect(() => {
    const open = selectedEmail;
    if (!client || !open || open.keywords?.$draft || isMobile || isScheduledView || !replyDraftMessageIds) {
      setReplyDraft(null);
      return;
    }
    const fresh = replyDraftScan?.emailId === open.id;
    const noted = conversationDraftsRef.current;
    const known = noted && noted.threadId === open.threadId && noted.emailId === open.id ? noted.drafts : null;
    if (!fresh && !known) {
      // The conversation isn't here yet: keep what this message had.
      setReplyDraft((prev) => (prev?.emailId === open.id ? prev : null));
      return;
    }
    if (!fresh && known?.length === 0) {
      setReplyDraft(null);
      return;
    }
    const { client: threadClient, accountId, clientAccountId } = resolveEmailBlobContext(emailStore.getState, open, client);
    if (!threadClient) return;
    let cancelled = false;
    void (async () => {
      const drafts = fresh ? await threadDrafts(threadClient, open.threadId, accountId).catch(() => []) : known ?? [];
      const found = await findReplyDraft(drafts, open, (id) => threadClient.getEmail(id, accountId), viewTrashIds());
      if (cancelled) return;
      setReplyDraft(found ? {
        emailId: open.id,
        draft: { ...found, sourceClientAccountId: open.sourceClientAccountId, sourceAccountId: open.sourceAccountId },
        source: { accountId, localAccountId: clientAccountId ?? activeAccountId ?? undefined },
      } : null);
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the open message and what can change its drafts
  }, [selectedEmail?.id, replyDraftMessageIds, mvConversationResult, replyDraftScan, client, isMobile, isScheduledView]);
  // A composer closing may have saved, sent or discarded a reply draft.
  const scanReplyDrafts = () => {
    const open = emailStore.getState().selectedEmail;
    if (open) setReplyDraftScan((prev) => ({ emailId: open.id, n: (prev?.n ?? 0) + 1 }));
  };
  const composerWasOpenRef = useRef(showComposer);
  useEffect(() => {
    if (composerWasOpenRef.current && !showComposer) scanReplyDrafts();
    composerWasOpenRef.current = showComposer;
  }, [showComposer]); // eslint-disable-line react-hooks/exhaustive-deps -- scanReplyDrafts only sets state
  const discardReplyDraft = () => {
    const kept = replyDraft;
    if (!kept) return;
    setReplyDraft(null);
    discardWithUndo(() => {
      void handleDiscardDraft(kept.draft.id, kept.source).then(scanReplyDrafts);
    }, { discarded: tComposeUx('draft_discarded'), undo: tComposeUx('undo') }, () => setReplyDraft(kept));
  };
  return { scanReplyDrafts, discardReplyDraft };
}
