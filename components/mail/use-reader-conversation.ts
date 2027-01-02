"use client";

import { Email } from "@/lib/jmap/types";
import { resolveEmailBlobContext, trashIdsInView } from "@/stores/email/routing";
import { type EmailBlobContext, type EmailActionSource } from "@/stores/email/types";
import { annotateScheduledEmails } from "@/stores/email/scheduled";
import { useEffect, useRef } from "react";
import { settleSent, mergeEchoes, raiseThreadCount, sentEcho, addEcho } from "@/lib/held-send";
import { threadKeyFor, emailKeyFor, withoutTrashed } from "@/lib/thread-utils";
import { actionKeyFor } from "@/lib/mail-origin";
import { singleEmailMatcher } from "@/stores/email/row-patches";
import { emailHooks } from "@/lib/plugin-hooks";
import { type IJMAPClient } from "@/lib/jmap/client-interface";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";
import { sourceStamps } from "@/lib/source-stamps";
import { nextInOrder, type DraftsChanged } from "@/components/mail/use-reply-drafts";

/**
 * How long opening a Mountain View message waits for its conversation once the
 * message itself has loaded, before showing it with a placeholder. (#1223)
 */
export const MV_CONVERSATION_WAIT_MS = 800;

export interface ReaderConversationInput {
  client: IJMAPClient | null;
  conversationDraftsRef: React.RefObject<{ threadId: string; emailKey: string; order: number; drafts: Email[]; } | null>;
  draftsChangedRef: React.RefObject<DraftsChanged>;
  cursorOnly: boolean;
  markAsRead: (client: IJMAPClient, emailId: string, read: boolean, emailKey?: string | undefined, source?: EmailActionSource | undefined) => Promise<boolean>;
  mvConversationLoadRef: React.RefObject<{ client: IJMAPClient; accountId?: string | undefined; threadId: string; emailId: string; startedAt: number; order: number; promise: Promise<Email[] | null>; } | null>;
  mvConversationResult: { emails: Email[]; source: EmailBlobContext; threadId: string; } | null;
  mvConversationSettledRef: React.RefObject<{ emailId: string; threadId: string; client: IJMAPClient | null; accountId?: string | undefined; } | null>;
  readerConversationView: boolean;
  selectedEmail: Email | null;
  setMvConversationLoading: (next: React.SetStateAction<string | null>) => void;
  setMvConversationResult: (next: React.SetStateAction<{ emails: Email[]; source: EmailBlobContext; threadId: string; } | null>) => void;
}

/**
 * The conversation the reading pane shows the open message in (Mountain View,
 * and the conversation in the reader): loading it, a sent reply shown in it
 * before the server lists it, and its messages' bodies and read state.
 */
export function useReaderConversation({
  client, conversationDraftsRef, cursorOnly, draftsChangedRef, markAsRead, mvConversationLoadRef, mvConversationResult,
  mvConversationSettledRef, readerConversationView, selectedEmail, setMvConversationLoading,
  setMvConversationResult,
}: ReaderConversationInput) {
  const emailStore = useEmailStoreApi();
  // Mountain View reads a message inside its conversation, as Gmail does: load
  // the rest of the thread (list properties only) whenever another opens.
  const mvConversationThreadId = readerConversationView && !cursorOnly ? (selectedEmail?.threadId ?? null) : null;
  const mvConversationRef = readerConversationView && !cursorOnly ? selectedEmail : null;
  const mvConversationRoute = (ref: Email, fallback: NonNullable<typeof client>) => {
    const source = resolveEmailBlobContext(emailStore.getState, ref, fallback);
    return { threadClient: source.client, accountId: source.accountId };
  };
  const mvBlobSource = resolveEmailBlobContext(emailStore.getState, mvConversationRef, client);
  // Messages just deleted on their own: a conversation fetched before the
  // server moved them leaves them out too (#2124). Once the move is done the
  // Trash filter does that, and a message restored from Trash later shows.
  const hiddenKeysRef = useRef(new Set<string>());
  // Do not render the previous owner's cards while the replacement loads.
  const mvConversation = mvConversationResult?.source.client === mvBlobSource.client
    && mvConversationResult?.source.accountId === mvBlobSource.accountId
    && mvConversationResult?.threadId === mvConversationThreadId
    ? mvConversationResult.emails : null;
  const fetchMvConversation = async (
    ref: Email, threadClient: NonNullable<typeof client>, accountId: string | undefined, order: number,
  ): Promise<Email[] | null | undefined> => {
    try {
      const thread = await threadClient.getThread(ref.threadId, accountId);
      if (!thread) return undefined;
      const ids = thread.emailIds ?? [];
      if (ids.length < 2) {
        conversationDraftsRef.current = { threadId: ref.threadId, emailKey: emailKeyFor(ref), order, drafts: [] };
        return null;
      }
      const emails = await threadClient.getSomeEmails(ids, accountId);
      // Carry the open message's source stamps, so opening one of these
      // in a merged view reaches the right account.
      for (const e of emails) Object.assign(e, sourceStamps(ref));
      const scheduledSubmissionByEmailId = emailStore.getState().scheduledSubmissionByEmailId;
      const annotated = annotateScheduledEmails(emailStore.getState, emails, scheduledSubmissionByEmailId);
      conversationDraftsRef.current = {
        threadId: ref.threadId, emailKey: emailKeyFor(ref), order,
        drafts: annotated.filter((e) => e.id !== ref.id && e.keywords?.$draft),
      };
      return withoutTrashed(annotated, annotated.find((e) => e.id === ref.id) ?? ref, trashIdsInView(emailStore.getState()))
        .filter((e) => e.id === ref.id || (!e.keywords?.$draft && !hiddenKeysRef.current.has(emailKeyFor(e))))
        .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
    } catch {
      return undefined;
    }
  };

  // Fetches the conversation around `ref`, oldest first. Opening a message
  // starts this next to the message fetch, and the effect below picks up that
  // same request rather than sending a second one.
  // `source`: where `ref` is, when the caller knows it better than the view
  // on screen (a link names its account).
  const loadMvConversation = (ref: Email, fallback: NonNullable<typeof client>, source?: EmailBlobContext): Promise<Email[] | null> => {
    const { threadClient, accountId } = source ? { threadClient: source.client, accountId: source.accountId } : mvConversationRoute(ref, fallback);
    if (!threadClient) return Promise.resolve(null);
    const pending = mvConversationLoadRef.current;
    // Bare ids overlap across shared owners and across connected clients.
    if (pending?.client === threadClient && pending.accountId === accountId
      && pending.threadId === ref.threadId && pending.emailId === ref.id
      && Date.now() - pending.startedAt < 10_000
      // Read before a composer closed or sent: its drafts, and what is sent, are old.
      && pending.order > draftsChangedRef.current.order) return pending.promise;
    const startedAt = Date.now();
    const order = nextInOrder();
    const promise = fetchMvConversation(ref, threadClient, accountId, order).then((res) => res ?? null);
    mvConversationLoadRef.current = { client: threadClient, accountId, threadId: ref.threadId, emailId: ref.id, startedAt, order, promise };
    return promise;
  };

  const reloadSeqRef = useRef(0);
  useEffect(() => {
    ++reloadSeqRef.current;
    const settled = mvConversationSettledRef.current;
    mvConversationSettledRef.current = null;
    if (!mvConversationThreadId || !client || !mvConversationRef) {
      setMvConversationResult(null);
      setMvConversationLoading(null);
      return;
    }
    if (settled && settled.emailId === mvConversationRef.id && settled.threadId === mvConversationThreadId
      && settled.client === mvBlobSource.client && settled.accountId === mvBlobSource.accountId) {
      // The open already has the conversation on screen with the message.
      setMvConversationLoading(null);
      return;
    }
    let cancelled = false;
    setMvConversationResult(null);
    setMvConversationLoading(mvConversationThreadId);
    void loadMvConversation(mvConversationRef, client).then((conversation) => {
      if (cancelled) return;
      setMvConversationResult(conversation ? {
        emails: conversation, source: mvBlobSource, threadId: mvConversationThreadId,
      } : null);
      setMvConversationLoading(null);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the open message, not on every list refresh
  }, [mvConversationThreadId, mvConversationRef?.id, mvBlobSource.client, mvBlobSource.accountId, client]);
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // mail-p2-1: a reply that went out shows at the end of the open
  // conversation at once, then the server's reading of the thread replaces
  // it (a moment later, and again after a few seconds for a server that
  // threads new mail late).
  const confirmConversation = async (ref: Email, sentEmailId?: string): Promise<boolean> => {
    if (!client || emailStore.getState().selectedEmail?.threadId !== ref.threadId) return true;
    mvConversationLoadRef.current = null;
    const fresh = await loadMvConversation(ref, client);
    if (!fresh || emailStore.getState().selectedEmail?.threadId !== ref.threadId) return true;
    // A reply read back in its Undo window carries its send time; once that
    // has passed it went out, whatever the scheduled list said then.
    const settled = settleSent(fresh);
    // The conversation on screen is this view's; the list's count below is
    // the store's, which other views (another Pro tab) still show.
    if (mountedRef.current) {
      setMvConversationResult((prev) => prev && prev.threadId === ref.threadId
        ? { ...prev, emails: mergeEchoes(settled, prev.emails) }
        : prev);
    }
    // The list row counts the reply too, once the server has it (mail-p3, p2-1).
    emailStore.setState((state) => {
      const counts = raiseThreadCount(state.threadEmailCounts, threadKeyFor(ref), fresh.length);
      return counts ? { threadEmailCounts: counts } : {};
    });
    return !sentEmailId || fresh.some((e) => e.id === sentEmailId);
  };
  const echoSentReply = (replied: Email | null | undefined, sent: {
    emailId?: string; scheduledSendAt?: string; to: string[]; cc?: string[]; subject: string; text: string; fromEmail?: string; fromName?: string;
  }) => {
    if (!replied || !client || !readerConversationView) return;
    const open = emailStore.getState().selectedEmail;
    if (!open || open.threadId !== replied.threadId) return;
    const echo = sentEcho({ ...sent, threadId: replied.threadId });
    setMvConversationResult((prev) => {
      if (prev && prev.threadId === replied.threadId) return { ...prev, emails: addEcho(prev.emails, echo) };
      if (prev) return prev;
      // A message alone so far: it becomes a conversation of two.
      return { emails: [open, echo], source: resolveEmailBlobContext(emailStore.getState, open, client), threadId: replied.threadId };
    });
    setTimeout(() => {
      void confirmConversation(open, sent.emailId).then((confirmed) => {
        if (!confirmed) setTimeout(() => { void confirmConversation(open, sent.emailId); }, 7000);
      });
    }, 2000);
  };
  const dropEcho = (emailId: string | undefined) => {
    if (!emailId) return;
    setMvConversationResult((prev) => {
      if (!prev || !prev.emails.some((e) => e.id === emailId)) return prev;
      const emails = prev.emails.filter((e) => e.id !== emailId);
      return emails.length > 1 ? { ...prev, emails } : null;
    });
  };

  // A message deleted on its own leaves the conversation on screen.
  const hideConversationEmail = (email: Email) => {
    const key = emailKeyFor(email);
    hiddenKeysRef.current.add(key);
    setTimeout(() => hiddenKeysRef.current.delete(key), 30_000);
    dropEcho(email.id);
  };
  // A message Undo put back (or whose delete didn't happen) returns to its
  // conversation, if that is still the one on screen; with only the open
  // message left it becomes a conversation of two again.
  const restoreConversationEmail = (email: Email) => {
    hiddenKeysRef.current.delete(emailKeyFor(email));
    const open = emailStore.getState().selectedEmail;
    if (!client || !open || open.threadId !== email.threadId) return;
    setMvConversationResult((prev) => {
      if (prev && prev.threadId !== email.threadId) return prev;
      const emails = prev ? prev.emails : [open];
      if (emails.some((e) => e.id === email.id)) return prev;
      return {
        emails: [...emails, email].sort((a, b) => a.receivedAt.localeCompare(b.receivedAt)),
        source: prev?.source ?? resolveEmailBlobContext(emailStore.getState, open, client),
        threadId: email.threadId,
      };
    });
  };

  // Only the conversation the message is in: another may be on screen by now.
  const patchMvConversation = (target: Email, patch: (e: Email) => Email) =>
    setMvConversationResult(prev => prev && prev.threadId === target.threadId ? {
      ...prev, emails: prev.emails.map(e => e.id === target.id ? patch(e) : e),
    } : prev);
  // The conversation an open fetched, with the bodies its cards loaded while
  // the open was on its way: those cards ask only once, while fresher folders
  // and keywords from the server win. (#2010)
  const withLoadedBodies = (emails: Email[], threadId: string) => (prev: typeof mvConversationResult) => {
    if (!prev || prev.threadId !== threadId) return emails;
    const loaded = new Map(prev.emails.filter((e) => e.bodyValues).map((e) => [emailKeyFor(e), e]));
    return emails.map((e) => {
      if (e.bodyValues) return e;
      const old = loaded.get(emailKeyFor(e));
      return old
        ? { ...e, bodyValues: old.bodyValues, htmlBody: old.htmlBody, textBody: old.textBody, attachments: old.attachments, headers: old.headers, bodyStructure: old.bodyStructure }
        : e;
    });
  };

  // Reloads the conversation on screen from the server (after a per-message
  // move, tag or Undo), keeping already-loaded card bodies, ignoring stale or
  // failed reloads, and ignoring a reply if another conversation or account is
  // open by then.
  const reloadMvConversation = async (threadId: string, source: EmailBlobContext): Promise<Email[] | null | undefined> => {
    if (!client || !source.client) return undefined;
    const isSameOpen = () => {
      const open = emailStore.getState().selectedEmail;
      if (!open || open.threadId !== threadId) return false;
      const openSource = resolveEmailBlobContext(emailStore.getState, open, client);
      return openSource.client === source.client && openSource.accountId === source.accountId;
    };
    if (!isSameOpen()) return undefined;
    const seq = ++reloadSeqRef.current;
    mvConversationLoadRef.current = null;
    const fresh = await fetchMvConversation(emailStore.getState().selectedEmail!, source.client, source.accountId, nextInOrder());
    if (!mountedRef.current || seq !== reloadSeqRef.current || !isSameOpen() || fresh === undefined) return undefined;
    setMvConversationResult((prev) => fresh ? { emails: withLoadedBodies(fresh, threadId)(prev), source, threadId } : null);
    return fresh;
  };

  // An unfolded conversation message needs its body: the thread fetch above
  // only carries list properties.
  const handleLoadConversationEmail = async (target: Email): Promise<Email | null> => {
    if (!client) return null;
    const { threadClient, accountId } = mvConversationRoute(target, client);
    if (!threadClient) return null;
    const fetched = await threadClient.getEmail(target.id, accountId);
    if (!fetched) return null;
    const full: Email = { ...fetched, ...sourceStamps(target) };
    patchMvConversation(target, (e) => ({ ...full, keywords: e.keywords }));
    return full;
  };

  // Reading an unfolded message marks it read. Older messages of the thread
  // are often not in the loaded list (another folder, an older page), where
  // the store's markAsRead has nothing to update, so those go to the server
  // directly. (#1222)
  const handleMarkConversationEmailRead = async (target: Email) => {
    if (!client || target.keywords?.$seen) return;
    try {
      if (emailStore.getState().emails.some(singleEmailMatcher(target.id, actionKeyFor(target)))) {
        await markAsRead(client, target.id, true, actionKeyFor(target));
        // Still unread: a plugin stopped it, so the copy here stays unread too.
        if (!emailStore.getState().emails.find(singleEmailMatcher(target.id, actionKeyFor(target)))?.keywords?.$seen) return;
      } else {
        // Not in the store's list, so the store action can't ask plugins.
        if (emailHooks.onBeforeEmailReadStateChange.size > 0
          && !(await emailHooks.onBeforeEmailReadStateChange.intercept({ emailIds: [target.id], read: true }))) {
          return;
        }
        const { threadClient, accountId } = mvConversationRoute(target, client);
        if (!threadClient) return;
        await threadClient.markAsRead(target.id, true, accountId);
        void emailHooks.onEmailReadStateChange.emit({ emailIds: [target.id], read: true });
      }
      patchMvConversation(target, (e) => ({ ...e, keywords: { ...e.keywords, $seen: true } }));
    } catch (error) {
      console.error('Failed to mark conversation message read:', error);
    }
  };
  return {
    mvConversation, loadMvConversation, reloadMvConversation, echoSentReply, dropEcho, hideConversationEmail, restoreConversationEmail,
    withLoadedBodies, handleLoadConversationEmail, handleMarkConversationEmailRead, patchMvConversation,
  };
}
