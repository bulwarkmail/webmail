"use client";

import { useCallback } from "react";
import { tabLogin } from "@/components/pro/pro-tab-login";
import { usePopoutsAvailable } from "@/hooks/use-popouts-available";
import { openDraftWindow, openMessageWindow } from "@/lib/popout/open";
import { useProTabStore, type ProTab } from "@/stores/pro-tab-store";

// An open composer hands itself over: only it has the text that isn't saved yet, and it
// lets go of it once it is on screen in the window (EmailComposerProps.popOutRef).
const composers = new Map<string, () => void>();

export function registerComposerPopOut(tabId: string, popOut: () => void): () => void {
  composers.set(tabId, popOut);
  return () => {
    if (composers.get(tabId) === popOut) composers.delete(tabId);
  };
}

/** Whether a tab can go to a window of its own here: a message or a message being written. */
export function useTabWindows(): (tab: ProTab) => boolean {
  const messages = usePopoutsAvailable("message");
  const composing = usePopoutsAvailable("compose");
  return useCallback((tab) => {
    if (tab.kind === "email") return messages && !!tab.emailData;
    if (tab.kind === "compose") return composing && (composers.has(tab.id) || !!tab.draft);
    return false;
  }, [messages, composing]);
}

/** In the click, as a browser opens a window for nothing else. The tab goes once the window is there. */
export function moveTabToWindow(tab: ProTab): void {
  const { closeTab } = useProTabStore.getState();
  if (tab.kind === "email" && tab.emailData) {
    const { emailId, accountId, clientAccountId } = tab.emailData;
    if (openMessageWindow({ emailId, localAccountId: tabLogin(clientAccountId), ownerAccountId: accountId || null })) closeTab(tab.id);
    return;
  }
  if (tab.kind !== "compose") return;
  const popOut = composers.get(tab.id);
  if (popOut) popOut();
  // Not opened since the reload: there is only its draft.
  else if (tab.draft && openDraftWindow(tab.draft)) closeTab(tab.id);
}
