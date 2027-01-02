"use client";

import { useEffect, useRef } from "react";
import { emailKeyFor, threadKeyFor } from "@/lib/thread-utils";
import { pickedEmail } from "@/stores/email/slices/selection";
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
 * replaced since, or none. Both are numbered (nextInOrder).
 */
export interface DraftsChanged {
  order: number;
  messages: Map<string, number>;
}

let lastInOrder = 0;
/** What came before what. The clock can't tell when both fall in one millisecond. */
export const nextInOrder = () => ++lastInOrder;

export interface ReplyDraftsInput {
  activeAccountId: string | null;
  /** The message the open composer answers. */
  answeredEmailKey: string | undefined;
  composerSessionId: number;
  client: IJMAPClient | null;
  conversationDraftsRef: React.RefObject<{ threadId: string; emailKey: string; order: number; drafts: Email[]; } | null>;
  draftsChangedRef: React.RefObject<DraftsChanged>;
  forgetDiscardingDraft: (draftId: string) => void;
  handleDiscardDraft: (draftId: string, draft?: { accountId?: string | undefined; localAccountId?: string | undefined; blobId?: string } | undefined) => Promise<void>;
  /** The list's cursor is on the message, which isn't open. */
  cursorOnly: boolean;
  isScheduledView: boolean;
  /** A phone shows the message in a conversation that lists its drafts. */
  phoneConversationOpen: boolean;
  /** The reader loads the open message's conversation, and its drafts with it (conversationDraftsRef). */
  readerConversationView: boolean;
  /** The message whose drafts were looked at (emailKeyFor). Until then Reply looks for itself. */
  replyDraftLookedRef: React.RefObject<string | null>;
  /** A draft whose Discard still offers Undo: neither the reader nor Reply offers it. */
  noteDiscardingDraft: (draftId: string) => void;
  mvConversationResult: { emails: Email[]; source: EmailBlobContext; threadId: string; } | null;
  replyDraft: { emailKey: string; draft: Email; source: DraftSource; } | null;
  replyDraftScan: { emailKey: string; n: number; } | null;
  selectedEmail: Email | null;
  setReplyDraft: (next: React.SetStateAction<{ emailKey: string; draft: Email; source: DraftSource; } | null>) => void;
  setReplyDraftScan: React.Dispatch<React.SetStateAction<{ emailKey: string; n: number; } | null>>;
  showComposer: boolean;
  tComposeUx: ReturnType<typeof useTranslations<"compose_ux">>;
  viewTrashIds: () => Set<string>;
}

/** How long an own reading of a message's drafts is used again, as with a conversation's. */
const DRAFTS_FRESH_MS = 10_000;

/**
 * The open message's reply draft (compose-p2-6): found in its conversation,
 * or read on its own where the reader shows the message alone (a phone, "Show
 * the whole conversation" off, Bolt). Looked for again when a composer
 * closes, and thrown away with Undo.
 */
export function useReplyDrafts({
  activeAccountId, answeredEmailKey, client, composerSessionId, conversationDraftsRef, cursorOnly, draftsChangedRef,
  forgetDiscardingDraft, handleDiscardDraft, isScheduledView, mvConversationResult, noteDiscardingDraft, phoneConversationOpen,
  readerConversationView, replyDraft, replyDraftLookedRef, replyDraftScan, selectedEmail, setReplyDraft, setReplyDraftScan,
  showComposer, tComposeUx, viewTrashIds,
}: ReplyDraftsInput) {
  const emailStore = useEmailStoreApi();
  // The open message's reply draft (compose-p2-6), also in Mountain View,
  // whose conversation leaves drafts out (#1937). Not in a phone's
  // conversation, which lists them.
  const ownReadsRef = useRef(new Map<string, { at: number; order: number; drafts: Email[] }>());
  const selectedKey = selectedEmail && emailKeyFor(selectedEmail);
  const replyDraftMessageIds = String(selectedEmail?.messageId ?? '');
  useEffect(() => {
    const open = selectedEmail;
    if (!client || !open || open.keywords?.$draft || phoneConversationOpen || isScheduledView || !replyDraftMessageIds) {
      setReplyDraft(null);
      return;
    }
    const key = emailKeyFor(open);
    const looked = () => { replyDraftLookedRef.current = key; };
    const noted = conversationDraftsRef.current;
    const changed = draftsChangedRef.current.messages.get(key);
    // A one-message count skips the desktop conversation fetch. A reply
    // may have been saved since the list loaded, so check once on open.
    const readSeparately = !readerConversationView || emailStore.getState().threadEmailCounts.get(threadKeyFor(open)) === 1;
    const ownRead = readSeparately ? ownReadsRef.current.get(key) : undefined;
    const known = noted && noted.threadId === open.threadId && noted.emailKey === key
      && (changed === undefined || noted.order > changed) ? noted.drafts
      : ownRead && Date.now() - ownRead.at < DRAFTS_FRESH_MS && ownRead.order > draftsChangedRef.current.order ? ownRead.drafts : null;
    const scanPending = replyDraftScan?.emailKey === key
      && !(noted && noted.threadId === open.threadId && noted.emailKey === key && noted.order > replyDraftScan.n);
    const fresh = scanPending || (changed !== undefined && !known)
      || (!known && readSeparately && !cursorOnly);
    if (!fresh && !known) {
      // The conversation isn't here yet: keep what this message had.
      setReplyDraft((prev) => (prev?.emailKey === key ? prev : null));
      return;
    }
    if (!fresh && known?.length === 0) {
      looked();
      setReplyDraft(null);
      return;
    }
    const { client: threadClient, accountId, clientAccountId } = resolveEmailBlobContext(emailStore.getState, open, client);
    if (!threadClient) return;
    let cancelled = false;
    void (async () => {
      const at = Date.now();
      const order = nextInOrder();
      const read = fresh ? await threadDrafts(threadClient, open.threadId, accountId).catch(() => null) : known;
      const found = await findReplyDraft(read ?? [], open, (id) => threadClient.getEmail(id, accountId), viewTrashIds());
      if (cancelled) return;
      if (read) looked();
      if (read && fresh && readSeparately) {
        if (ownReadsRef.current.size > 50) ownReadsRef.current.clear();
        ownReadsRef.current.set(key, { at, order, drafts: read });
      }
      // Nothing left to look for. With a draft the look repeats, unless the
      // conversation was read since: the list may still count the message alone.
      if (fresh && read && !found && draftsChangedRef.current.messages.get(key) === changed) draftsChangedRef.current.messages.delete(key);
      setReplyDraft(found ? {
        emailKey: key,
        draft: { ...found, sourceClientAccountId: open.sourceClientAccountId, sourceAccountId: open.sourceAccountId },
        source: { accountId: accountId ?? threadClient.getAccountId(), localAccountId: clientAccountId ?? activeAccountId ?? undefined },
      } : null);
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the open message and what can change its drafts
  }, [selectedKey, replyDraftMessageIds, mvConversationResult, replyDraftScan, client, cursorOnly, phoneConversationOpen, readerConversationView, isScheduledView]);
  // A composer closing may have saved, sent or discarded a reply draft. The
  // message it answers may not be the open one any more: it is looked at when
  // it opens again.
  const scanReplyDrafts = (answered: string | undefined) => {
    const order = nextInOrder();
    draftsChangedRef.current.order = order;
    if (answered) draftsChangedRef.current.messages.set(answered, order);
    const state = emailStore.getState();
    const open = state.selectedEmail;
    const picked = pickedEmail(state);
    if (open && (!picked || emailKeyFor(picked) === emailKeyFor(open))) {
      setReplyDraftScan({ emailKey: emailKeyFor(open), n: order });
    }
  };
  useEffect(() => {
    if (!showComposer) return;
    return () => scanReplyDrafts(answeredEmailKey);
  }, [showComposer, composerSessionId]); // eslint-disable-line react-hooks/exhaustive-deps -- the message of the session that closes; scanReplyDrafts only sets state
  const discardReplyDraft = () => {
    const kept = replyDraft;
    if (!kept) return;
    setReplyDraft(null);
    noteDiscardingDraft(kept.draft.id);
    discardWithUndo(() => {
      void handleDiscardDraft(kept.draft.id, { ...kept.source, blobId: kept.draft.blobId }).then(() => {
        forgetDiscardingDraft(kept.draft.id);
        scanReplyDrafts(kept.emailKey);
      });
    }, { discarded: tComposeUx('draft_discarded'), undo: tComposeUx('undo') }, () => {
      forgetDiscardingDraft(kept.draft.id);
      setReplyDraft(kept);
    });
  };
  return { scanReplyDrafts: () => scanReplyDrafts(answeredEmailKey), discardReplyDraft };
}
