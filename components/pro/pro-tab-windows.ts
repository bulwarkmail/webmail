"use client";

import { useCallback } from "react";
import { tabLogin } from "@/components/pro/pro-tab-login";
import { usePopoutsAvailable } from "@/hooks/use-popouts-available";
import { reserveDocumentPlace } from "@/lib/documents/open-document";
import { documentKey, type OpenableDocument } from "@/lib/documents/types";
import { hasWindowAddress } from "@/lib/documents/window-url";
import { openDraftWindow, openMessageWindow } from "@/lib/popout/open";
import { documentWindowsAvailable } from "@/lib/popout/support";
import { requestCloseDocument } from "@/stores/open-documents-store";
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
  // In a browser tab as well: elsewhere a message has a browser tab for that, but this one
  // is already out of the list and goes to a second screen.
  const windows = usePopoutsAvailable("compose");
  return useCallback((tab) => {
    if (!windows) return false;
    if (tab.kind === "email") return !!tab.emailData;
    if (tab.kind === "document") return tab.documentData?.name !== undefined && hasWindowAddress(tab.documentData) && documentWindowsAvailable();
    return tab.kind === "compose" && (composers.has(tab.id) || !!tab.draft);
  }, [windows]);
}

/** In the click, as a browser opens a window for nothing else. The tab goes once the window is there. */
export function moveTabToWindow(tab: ProTab): void {
  const { closeTab, requestCloseTab } = useProTabStore.getState();
  if (tab.kind === "email" && tab.emailData) {
    const { emailId, accountId, clientAccountId } = tab.emailData;
    // Asked, not told: a reply docked in it is kept as a draft first.
    if (openMessageWindow({ emailId, localAccountId: tabLogin(clientAccountId), ownerAccountId: accountId || null })) requestCloseTab(tab.id);
    return;
  }
  if (tab.kind === "document" && tab.documentData?.name !== undefined) {
    const doc = tab.documentData as OpenableDocument;
    // The window opens in the click and waits: the editor here saves first, and lets go.
    const place = reserveDocumentPlace({ place: "window", blockedText: "" });
    void (doc.preview ? Promise.resolve(true) : requestCloseDocument(documentKey(doc))).then((closed) => {
      if (!closed) {
        place.cancel();
        return;
      }
      closeTab(tab.id);
      place.open(doc);
    });
    return;
  }
  if (tab.kind !== "compose") return;
  const popOut = composers.get(tab.id);
  if (popOut) popOut();
  // Not opened since the reload: there is only its draft.
  else if (tab.draft && openDraftWindow(tab.draft)) closeTab(tab.id);
}
