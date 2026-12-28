"use client";

import { useEffect } from "react";
import { resolveEmailBlobContext } from "@/stores/email/routing";
import { threadDrafts, findReplyDraft } from "@/lib/reply-drafts";
import { discardWithUndo } from "@/lib/compose/draft-close-toast";
import { type IJMAPClient } from "@/lib/jmap/client-interface";
import { type Email } from "@/lib/jmap/types";
import { type EmailBlobContext } from "@/stores/email/types";
import { type DraftSource } from "@/lib/draft-source";
import { type useTranslations } from "next-intl";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";

/**
 * When a composer last closed, sent or discarded something, and for which
 * messages. A conversation read before that may name a draft that has been
 * replaced since, or none.
 */
export interface DraftsChanged {
  at: number;
  messages: Map<string, number>;
}

export interface ReplyDraftsInput {
  activeAccountId: string | null;
  /** The message the open composer answers. */
  answeredEmailId: string | undefined;
  composerSessionId: number;
  client: IJMAPClient | null;
  conversationDraftsRef: React.RefObject<{ threadId: string; emailId: string; startedAt: number; drafts: Email[]; } | null>;
  draftsChangedRef: React.RefObject<DraftsChanged>;
  forgetDiscardingDraft: (draftId: string) => void;
  handleDiscardDraft: (draftId: string, draft?: { accountId?: string | undefined; localAccountId?: string | undefined; } | undefined) => Promise<void>;
  isMobile: boolean;
  isScheduledView: boolean;
  /** A draft whose Discard still offers Undo: neither the reader nor Reply offers it. */
  noteDiscardingDraft: (draftId: string) => void;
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
  activeAccountId, answeredEmailId, client, composerSessionId, conversationDraftsRef, draftsChangedRef,
  forgetDiscardingDraft, handleDiscardDraft, isMobile, isScheduledView, mvConversationResult, noteDiscardingDraft, replyDraft, replyDraftScan, selectedEmail, setReplyDraft, setReplyDraftScan,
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
    const noted = conversationDraftsRef.current;
    const changedAt = draftsChangedRef.current.messages.get(open.id);
    const known = noted && noted.threadId === open.threadId && noted.emailId === open.id
      && (changedAt === undefined || noted.startedAt > changedAt) ? noted.drafts : null;
    const fresh = replyDraftScan?.emailId === open.id || (changedAt !== undefined && !known);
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
      const read = fresh ? await threadDrafts(threadClient, open.threadId, accountId).catch(() => null) : known;
      const found = await findReplyDraft(read ?? [], open, (id) => threadClient.getEmail(id, accountId), viewTrashIds());
      if (cancelled) return;
      // Nothing left to look for. With a draft the look repeats, unless the
      // conversation was read since: the list may still count the message alone.
      if (fresh && read && !found && draftsChangedRef.current.messages.get(open.id) === changedAt) draftsChangedRef.current.messages.delete(open.id);
      setReplyDraft(found ? {
        emailId: open.id,
        draft: { ...found, sourceClientAccountId: open.sourceClientAccountId, sourceAccountId: open.sourceAccountId },
        source: { accountId, localAccountId: clientAccountId ?? activeAccountId ?? undefined },
      } : null);
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the open message and what can change its drafts
  }, [selectedEmail?.id, replyDraftMessageIds, mvConversationResult, replyDraftScan, client, isMobile, isScheduledView]);
  // A composer closing may have saved, sent or discarded a reply draft. The
  // message it answers may not be the open one any more: it is looked at when
  // it opens again.
  const scanReplyDrafts = (answered: string | undefined) => {
    const at = Date.now();
    draftsChangedRef.current.at = at;
    if (answered) draftsChangedRef.current.messages.set(answered, at);
    const open = emailStore.getState().selectedEmail;
    if (open) setReplyDraftScan((prev) => ({ emailId: open.id, n: (prev?.n ?? 0) + 1 }));
  };
  useEffect(() => {
    if (!showComposer) return;
    return () => scanReplyDrafts(answeredEmailId);
  }, [showComposer, composerSessionId]); // eslint-disable-line react-hooks/exhaustive-deps -- the message of the session that closes; scanReplyDrafts only sets state
  const discardReplyDraft = () => {
    const kept = replyDraft;
    if (!kept) return;
    setReplyDraft(null);
    noteDiscardingDraft(kept.draft.id);
    discardWithUndo(() => {
      void handleDiscardDraft(kept.draft.id, kept.source).then(() => {
        forgetDiscardingDraft(kept.draft.id);
        scanReplyDrafts(kept.emailId);
      });
    }, { discarded: tComposeUx('draft_discarded'), undo: tComposeUx('undo') }, () => {
      forgetDiscardingDraft(kept.draft.id);
      setReplyDraft(kept);
    });
  };
  return { scanReplyDrafts, discardReplyDraft };
}
