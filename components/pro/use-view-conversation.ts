"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Email } from "@/lib/jmap/types";
import type { EmailBlobContext } from "@/stores/email/types";
import { emailHooks } from "@/lib/plugin-hooks";

export interface ViewConversation {
  /** Every message of the open message's conversation, oldest first; undefined while there is none. */
  emails: Email[] | undefined;
  /** The conversation is on its way. */
  pending: boolean;
  /** Fetches a folded message's body when it unfolds. */
  loadBody: (target: Email) => Promise<Email | null>;
  /** An unfolded message was read. */
  markRead: (target: Email) => Promise<void>;
}

/** A conversation as it was fetched for one of its messages. `emails` is null when that is its only one. */
export interface LoadedConversation {
  threadId: string;
  openId: string;
  emails: Email[] | null;
}

/** Every message of `open`'s conversation, oldest first: drafts are left out except the open one. */
export async function loadConversation(source: EmailBlobContext, open: Pick<Email, 'id' | 'threadId'>): Promise<LoadedConversation> {
  const { client, accountId } = source;
  const fetchAll = async () => {
    const thread = client && open.threadId ? await client.getThread(open.threadId, accountId) : null;
    const ids = thread?.emailIds ?? [];
    if (!client || ids.length < 2) return null;
    const emails = (await client.getSomeEmails(ids, accountId))
      .filter((e) => e.id === open.id || !e.keywords?.$draft)
      .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
    return emails.length > 1 ? emails : null;
  };
  return { threadId: open.threadId, openId: open.id, emails: await fetchAll().catch(() => null) };
}

/**
 * The conversation around a message read outside the mail page (a message
 * window), fetched the way the mail page's reading pane fetches it: the
 * thread's ids, then their list properties, drafts left out except the open
 * one, oldest first. A conversation of one message is none. `loaded` is the
 * one that came with the message: nothing is fetched or pending then.
 */
export function useViewConversation({ enabled, email, source, loaded, onChanged }: {
  enabled: boolean;
  email: Email | null;
  source: EmailBlobContext;
  loaded?: LoadedConversation;
  onChanged?: () => void;
}): ViewConversation {
  const threadId = enabled ? email?.threadId ?? null : null;
  const openId = email?.id ?? null;
  const [result, setResult] = useState<LoadedConversation | null>(null);
  const cameWith = threadId && loaded?.threadId === threadId && loaded.openId === openId ? loaded : undefined;
  const [taken, setTaken] = useState<LoadedConversation | undefined>();
  if (taken !== cameWith) {
    setTaken(cameWith);
    if (cameWith) setResult(cameWith);
  }
  const [pending, setPending] = useState(false);
  const seqRef = useRef(0);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

  useEffect(() => {
    const seq = ++seqRef.current;
    const client = source.client;
    if (!threadId || !client) {
      setResult(null);
      setPending(false);
      return;
    }
    if (cameWith) {
      setPending(false);
      return;
    }
    setPending(true);
    void loadConversation({ client, accountId: source.accountId }, { id: openId!, threadId }).then((conversation) => {
      if (seq !== seqRef.current) return;
      setResult(conversation);
      setPending(false);
    });
  }, [threadId, openId, source.client, source.accountId, cameWith]);

  const patch = useCallback((id: string, change: (e: Email) => Email) => {
    setResult((prev) => (prev?.emails ? { ...prev, emails: prev.emails.map((e) => (e.id === id ? change(e) : e)) } : prev));
  }, []);

  const loadBody = useCallback(async (target: Email) => {
    const client = source.client;
    if (!client) return null;
    const seq = seqRef.current;
    const full = await client.getEmail(target.id, source.accountId).catch(() => null);
    if (!full || seq !== seqRef.current) return null;
    patch(target.id, (e) => ({ ...full, keywords: e.keywords }));
    return full;
  }, [source.client, source.accountId, patch]);

  const markRead = useCallback(async (target: Email) => {
    const client = source.client;
    if (!client || target.keywords?.$seen) return;
    try {
      if (emailHooks.onBeforeEmailReadStateChange.size > 0
        && !(await emailHooks.onBeforeEmailReadStateChange.intercept({ emailIds: [target.id], read: true }))) {
        return;
      }
      await client.markAsRead(target.id, true, source.accountId);
      void emailHooks.onEmailReadStateChange.emit({ emailIds: [target.id], read: true });
      patch(target.id, (e) => ({ ...e, keywords: { ...e.keywords, $seen: true } }));
      onChangedRef.current?.();
    } catch (error) {
      console.error("Failed to mark conversation message read:", error);
    }
  }, [source.client, source.accountId, patch]);

  return {
    emails: result && result.threadId === threadId ? result.emails ?? undefined : undefined,
    pending: pending && !!threadId && !cameWith,
    loadBody,
    markRead,
  };
}
