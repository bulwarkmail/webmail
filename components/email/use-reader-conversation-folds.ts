"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Email } from "@/lib/jmap/types";
import { emitThreadExpand } from "@/lib/plugin-thread-expand";
import { useQuietState } from "@/hooks/use-quiet-state";
import { conversationOpenPlan } from "./mv-conversation";

/**
 * Which messages of the open conversation are unfolded around the open one,
 * and whether the open one is folded too: a conversation opens with its
 * unread messages unfolded and the newest brought into view, and a reply
 * just sent is scrolled to.
 */
export function useReaderConversationFolds({ mvConversation, email }: {
  mvConversation: Email[] | undefined;
  email: Email | null;
}) {
  // Mountain View: which other messages of the conversation are unfolded. A
  // conversation opens with its unread messages unfolded, as Gmail does, so
  // reading the thread reads all of them.
  const [mvExpandedIds, setMvExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  const mvExpandedIdsRef = useRef(mvExpandedIds);
  mvExpandedIdsRef.current = mvExpandedIds;
  const mvExpandedThreadRef = useRef<string | null>(null);
  // The open message folds too, but only inside a conversation.
  const [mvOpenCollapsed, setMvOpenCollapsed] = useQuietState(false);
  useEffect(() => setMvOpenCollapsed(false), [email?.id, setMvOpenCollapsed]);
  // The newest message to unfold and scroll to once the conversation is drawn.
  const [mvNewestToShow, setMvNewestToShow] = useState<string | null>(null);
  useEffect(() => {
    if (!mvConversation || mvConversation.length === 0 || !email) {
      mvExpandedThreadRef.current = null;
      return;
    }
    const key = mvConversation[0].threadId;
    if (mvExpandedThreadRef.current === key) return;
    mvExpandedThreadRef.current = key;
    const plan = conversationOpenPlan(mvConversation, email.id);
    setMvExpandedIds(new Set(plan.expanded));
    if (plan.foldOpen) setMvOpenCollapsed(true);
    setMvNewestToShow(plan.newestId);
  }, [mvConversation, email, setMvOpenCollapsed]);
  useEffect(() => {
    if (!mvNewestToShow) return;
    const target = mvNewestToShow;
    setMvNewestToShow(null);
    const frame = requestAnimationFrame(() => {
      const card = document.querySelector<HTMLElement>(`[data-mv-conversation-expanded][data-email-id="${CSS.escape(target)}"]`);
      const pane = card?.closest<HTMLElement>('[data-reader-scroll]');
      if (!card || !pane) return;
      // Bring the newest message's start into view when it's below the fold.
      const cardTop = card.getBoundingClientRect().top - pane.getBoundingClientRect().top;
      if (cardTop > pane.clientHeight - 96) pane.scrollTop += cardTop - 8;
    });
    return () => cancelAnimationFrame(frame);
  }, [mvNewestToShow]);
  // A reply just sent joins the end of the conversation, folded like the
  // others: bring it into view so it's seen to be there (mail-p2-1).
  const lastEchoId = mvConversation?.filter((e) => e.sentEcho).at(-1)?.id ?? null;
  useEffect(() => {
    if (!lastEchoId) return;
    const frame = requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`[data-mv-conversation-card][data-email-id="${CSS.escape(lastEchoId)}"]`)
        ?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    });
    return () => cancelAnimationFrame(frame);
  }, [lastEchoId]);
  const toggleMvExpanded = useCallback((target: Email) => {
    emitThreadExpand(target.threadId, [target], !mvExpandedIdsRef.current.has(target.id));
    setMvExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(target.id)) next.delete(target.id);
      else next.add(target.id);
      return next;
    });
  }, []);
  return { mvExpandedIds, mvOpenCollapsed, setMvOpenCollapsed, toggleMvExpanded };
}
