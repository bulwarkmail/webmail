"use client";

import { useCallback, useRef, useState } from "react";
import type { Email, ThreadGroup } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { resolveEmailBlobContext, trashIdsInView } from "@/stores/email/routing";
import { withoutTrashed } from "@/lib/thread-utils";
import { messageMatcher } from "@/stores/email/row-patches";
import type { EmailBlobContext } from "@/stores/email/types";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";
import { sourceStamps } from "@/lib/source-stamps";

/**
 * A phone's conversation view: the thread on screen, its messages, and where
 * they are read from. Only the newest open may fill it: a slow fetch for a
 * conversation already left must not come back over another.
 */
export function usePhoneConversation(setActiveView: (view: 'list' | 'viewer') => void) {
  const emailStore = useEmailStoreApi();
  const [conversationThread, setConversationThread] = useState<ThreadGroup | null>(null);
  const [conversationEmails, setConversationEmails] = useState<Email[]>([]);
  const [conversationBlobSource, setConversationBlobSource] = useState<EmailBlobContext | undefined>();
  const [isLoadingConversation, setIsLoadingConversation] = useState(false);
  const conversationOpenSeqRef = useRef(0);

  /** Leaves the conversation; one still loading doesn't come back. */
  const closePhoneConversation = useCallback(() => {
    ++conversationOpenSeqRef.current;
    setConversationBlobSource(undefined);
    setConversationThread(null);
    setConversationEmails((prev) => (prev.length === 0 ? prev : []));
    setIsLoadingConversation(false);
  }, []);

  /** Shows `thread` with the messages it has, read from `source`. */
  const showPhoneConversation = useCallback((thread: ThreadGroup, emails: Email[], source: EmailBlobContext) => {
    setConversationThread(thread);
    setConversationBlobSource(source);
    setConversationEmails(emails);
    setIsLoadingConversation(false);
    setActiveView('viewer');
  }, [setActiveView]);

  // Opens a list row's conversation, read through its own login (never an
  // unrelated one), its messages stamped as the row is.
  const openPhoneConversation = async (thread: ThreadGroup, client: IJMAPClient | null) => {
    if (!client) return;
    const source = resolveEmailBlobContext(emailStore.getState, thread.latestEmail, client);
    // Never fetch a stamped thread through an unrelated login.
    if (!source.client) return;
    const openSeq = ++conversationOpenSeqRef.current;

    emailStore.getState().holdListRow(thread.threadKey);
    showPhoneConversation(thread, [], source);
    setIsLoadingConversation(true);

    try {
      const emails = await source.client.getThreadEmails(thread.threadId, source.accountId);
      if (openSeq !== conversationOpenSeqRef.current) return;
      // Preserve UI identity stamps; direct-folder messages stay unstamped.
      const ref = thread.latestEmail;
      const shown = withoutTrashed(emails, emails.find((e) => e.id === ref.id) ?? ref, trashIdsInView(emailStore.getState()));
      setConversationEmails(shown.map(e => ({ ...e, ...sourceStamps(ref) })));
    } catch (error) {
      if (openSeq !== conversationOpenSeqRef.current) return;
      console.error('Failed to fetch thread emails:', error);
      setConversationEmails(thread.emails);
    } finally {
      if (openSeq === conversationOpenSeqRef.current) setIsLoadingConversation(false);
    }
  };

  /** Changes one message of the conversation on screen, in each place that holds it. */
  const patchPhoneConversation = (target: Email, patch: (email: Email) => Email) => {
    const patched = (email: Email) => (messageMatcher(target)(email) ? patch(email) : email);
    setConversationThread((thread) => thread && { ...thread, latestEmail: patched(thread.latestEmail), emails: thread.emails.map(patched) });
    setConversationEmails((prev) => prev.map(patched));
  };

  return {
    patchPhoneConversation, conversationThread, conversationEmails, setConversationEmails, conversationBlobSource, isLoadingConversation,
    conversationOpenSeqRef, closePhoneConversation, showPhoneConversation, openPhoneConversation,
  };
}
