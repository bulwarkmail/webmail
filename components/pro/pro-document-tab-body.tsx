"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { DocumentPane } from "@/components/documents/document-pane";
import { DocumentPreview } from "@/components/documents/document-preview";
import { Button } from "@/components/ui/button";
import { useIsTabInFront, usePaneId } from "@/hooks/use-pane-context";
import { resolveDocument } from "@/lib/documents/resolve-document";
import { documentKey, type OpenableDocument } from "@/lib/documents/types";
import { useAuthStore } from "@/stores/auth-store";
import { requestCloseDocument, useOpenDocumentsStore } from "@/stores/open-documents-store";
import { registerProTabCloseInterceptor, useProTabStore, type ProTab } from "@/stores/pro-tab-store";

/**
 * A document in a tab (#2311). Closing the tab waits for the editor to save it. The tab
 * going out of sight, to the other pane or with the shell (a narrow window) changes
 * nothing for the editor, which stays where it is in the layout.
 */
export function ProDocumentTabBody({ tabId, doc }: { tabId: string; doc: NonNullable<ProTab["documentData"]> }) {
  const t = useTranslations("documents");
  const key = documentKey(doc);
  const inFront = useIsTabInFront();
  const paneId = usePaneId();
  const closeTab = useProTabStore((s) => s.closeTab);
  const nameDocumentTab = useProTabStore((s) => s.nameDocumentTab);
  const setFocusedPane = useProTabStore((s) => s.setFocusedPane);
  const open = useOpenDocumentsStore((s) => s.documents.some((entry) => entry.key === key));
  const connected = useAuthStore((s) => !!s.getClientForAccount(doc.login));
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const named = doc.name !== undefined;

  // Back after a reload by its ids: which document it is comes first.
  const docRef = useRef(doc);
  docRef.current = doc;
  useEffect(() => {
    if (named || !connected) return;
    let gone = false;
    setFailed(false);
    resolveDocument(docRef.current).then((found) => {
      if (gone) return;
      if (found) nameDocumentTab(tabId, found);
      else closeTab(tabId);
    }, () => { if (!gone) setFailed(true); });
    return () => { gone = true; };
  }, [named, connected, attempt, tabId, nameDocumentTab, closeTab]);

  const inEditor = named && !doc.preview;
  useEffect(() => {
    if (!inEditor) return;
    useOpenDocumentsStore.getState().open(docRef.current as OpenableDocument, { place: "pane" });
    return () => {
      // Closed, not only out of sight.
      if (!useProTabStore.getState().tabs.some((tab) => tab.id === tabId)) useOpenDocumentsStore.getState().close(key);
    };
  }, [inEditor, key, tabId]);

  useEffect(() => {
    if (!inEditor) return;
    return registerProTabCloseInterceptor(tabId, () => {
      void requestCloseDocument(key).then((closed) => { if (closed) closeTab(tabId); });
    });
  }, [inEditor, tabId, key, closeTab]);
  // The editor's own Close.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open) closeTab(tabId);
    wasOpen.current = open;
  }, [open, tabId, closeTab]);

  // A click in the editor reaches only its frame: the page sees the focus leave for it.
  useEffect(() => {
    if (!inFront || !paneId) return;
    let check: ReturnType<typeof setTimeout> | undefined;
    const onBlur = () => {
      check = setTimeout(() => {
        if (document.activeElement?.closest("[data-document-frame]")?.getAttribute("data-document-frame") === key) setFocusedPane(paneId);
      }, 0);
    };
    window.addEventListener("blur", onBlur);
    return () => {
      clearTimeout(check);
      window.removeEventListener("blur", onBlur);
    };
  }, [key, inFront, paneId, setFocusedPane]);

  if (failed) {
    return (
      <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 bg-background p-6 text-center">
        <p className="text-base font-medium text-foreground">{t("not_loaded")}</p>
        <Button onClick={() => setAttempt((n) => n + 1)}>{t("try_again")}</Button>
      </div>
    );
  }
  if (named && doc.preview) return <DocumentPreview doc={doc as OpenableDocument} onClose={() => closeTab(tabId)} />;
  return (
    <div className="flex h-full flex-col bg-background">
      <DocumentPane documentKey={key} shown={inFront} />
    </div>
  );
}
