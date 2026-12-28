"use client";

import { useEffect, useLayoutEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { DocumentPane } from "@/components/documents/document-pane";
import { DocumentPreview } from "@/components/documents/document-preview";
import { Button } from "@/components/ui/button";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { replaceWindowLocation } from "@/lib/browser-navigation";
import { getDesktopBridge } from "@/lib/desktop/bridge";
import { useDesktopWindowName } from "@/lib/desktop/window-name";
import { DOCUMENT_ADDRESS_WAIT_MS } from "@/lib/documents/open-document";
import { resolveDocument } from "@/lib/documents/resolve-document";
import { documentKey, type DocumentRef, type OpenableDocument } from "@/lib/documents/types";
import { documentOfWindowUrl, documentWindowUrl } from "@/lib/documents/window-url";
import { openPopoutChannel } from "@/lib/popout/channel";
import { closePopoutWindow } from "@/lib/popout/window-role";
import { useAuthStore } from "@/stores/auth-store";
import { useOpenDocumentsStore } from "@/stores/open-documents-store";
import { PopoutNotice, PopoutShell, PopoutSkeleton } from "./popout-shell";

/** How often a window that was opened first asks which document it is for. */
const ASK_AGAIN_MS = 500;

/** `/popout/document`: one document, in a browser tab or a window of its own (#2311). */
export function PopoutDocumentApp() {
  const t = useTranslations("documents");
  const tWindows = useTranslations("pwaWindows");
  // Read in the page only: the server draws the skeleton, and the page starts with the same.
  const [address, setAddress] = useState<{ waitId: string | null; doc: DocumentRef | null } | null>(null);
  useLayoutEffect(() => {
    const { search } = window.location;
    setAddress({ waitId: new URLSearchParams(search).get("wait"), doc: documentOfWindowUrl(search) });
  }, []);
  const waitId = address?.waitId;
  const [waitedTooLong, setWaitedTooLong] = useState(false);

  // Opened in the click for a file that was still being made (reserveDocumentPlace).
  useEffect(() => {
    if (!waitId) return;
    const channel = openPopoutChannel((message) => {
      if (message.type !== "document-given" || message.waitId !== waitId) return;
      stop();
      // The address is made here: what comes over the channel only says which document.
      if (message.doc) replaceWindowLocation(documentWindowUrl(message.doc));
      else closePopoutWindow();
    });
    const ask = () => channel?.post({ type: "document-awaited", waitId });
    const again = setInterval(ask, ASK_AGAIN_MS);
    const giveUp = setTimeout(() => { stop(); setWaitedTooLong(true); }, DOCUMENT_ADDRESS_WAIT_MS);
    const stop = () => {
      clearInterval(again);
      clearTimeout(giveUp);
      channel?.close();
    };
    ask();
    return stop;
  }, [waitId]);

  if (!address || (waitId && !waitedTooLong)) return <PopoutSkeleton label={tWindows("opening")} />;
  if (!address.doc) {
    return (
      <div className="flex h-dvh flex-col pt-[var(--app-top-inset)]">
        <PopoutNotice title={t("not_loaded")}><Button onClick={closePopoutWindow}>{tWindows("close_window")}</Button></PopoutNotice>
      </div>
    );
  }
  return (
    <PopoutShell kind="document" accountId={address.doc.login}>
      <DocumentWindow target={address.doc} />
    </PopoutShell>
  );
}

function DocumentWindow({ target }: { target: DocumentRef }) {
  const t = useTranslations("documents");
  const tWindows = useTranslations("pwaWindows");
  const key = documentKey(target);
  const connected = useAuthStore((s) => !!s.getClientForAccount(target.login));
  const [doc, setDoc] = useState<OpenableDocument | null>(null);
  const [state, setState] = useState<"finding" | "gone" | "failed">("finding");
  const [attempt, setAttempt] = useState(0);
  const open = useOpenDocumentsStore((s) => s.documents.some((entry) => entry.key === key));
  const [wasOpen, setWasOpen] = useState(false);
  useDocumentTitle(doc?.name ?? null);
  useDesktopWindowName(doc?.name ?? null);

  useEffect(() => {
    if (doc || !connected) return;
    let cancelled = false;
    setState("finding");
    resolveDocument(target).then(
      (found) => { if (!cancelled) { if (found) setDoc(found); else setState("gone"); } },
      () => { if (!cancelled) setState("failed"); },
    );
    return () => { cancelled = true; };
  }, [doc, connected, target, attempt]);

  useEffect(() => {
    if (!doc) return;
    if (!doc.preview) {
      useOpenDocumentsStore.getState().open(doc, { place: "pane" });
      setWasOpen(true);
    }
    // The desktop app brings the window back with this document at its next start.
    const { windows } = getDesktopBridge() ?? {};
    void windows?.setRestore?.([`${window.location.pathname}${window.location.search}`]);
    // Its session ended: the document goes with it, here and from that list.
    return () => {
      void windows?.setRestore?.([]);
      useOpenDocumentsStore.getState().close(documentKey(doc));
    };
  }, [doc]);
  // The editor's own Close.
  useEffect(() => {
    if (wasOpen && !open) closePopoutWindow();
  }, [wasOpen, open]);

  if (!doc) {
    if (state === "finding") return <PopoutSkeleton label={tWindows("opening")} />;
    return (
      <PopoutNotice title={t(state === "gone" ? "gone" : "not_loaded")}>
        {state === "failed" && <Button onClick={() => setAttempt((n) => n + 1)}>{t("try_again")}</Button>}
        <Button variant={state === "failed" ? "ghost" : "default"} onClick={closePopoutWindow}>{tWindows("close_window")}</Button>
      </PopoutNotice>
    );
  }
  return (
    <>
      {/* The row the window's buttons sit in, where it has them over the page. */}
      <div data-window-only="" data-window-top-row="" className="h-10 shrink-0 items-center border-b border-border px-4 text-sm font-medium">
        <span className="truncate">{doc.name}</span>
      </div>
      {doc.preview ? <div className="min-h-0 flex-1"><DocumentPreview doc={doc} onClose={closePopoutWindow} /></div> : <DocumentPane documentKey={key} />}
    </>
  );
}
