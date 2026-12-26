"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { Loader2, X } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { InlineQuestion } from "@/components/ui/ask-in-place";
import { IconButton } from "@/components/ui/icon-button";
import { useCloseOnBack } from "@/hooks/use-close-on-back";
import { useStrictestDevices } from "@/hooks/use-device-policy";
import { useFocusTrap } from "@/hooks/use-focus-trap";
import { quietWhileTyping, useQuietFrames, wakeFrame } from "@/hooks/use-quiet-frames";
import { useViewportBox } from "@/hooks/use-viewport-box";
import { isAppLockedNow } from "@/lib/app-lock/state";
import { apiFetch } from "@/lib/browser-navigation";
import { cn } from "@/lib/cn";
import { registerDocumentFlush } from "@/lib/compose-flush-registry";
import { getDesktopBridge } from "@/lib/desktop/bridge";
import { announceDocumentClosed, claimDocument, onShowDocument } from "@/lib/documents/across-windows";
import { EditorLink } from "@/lib/documents/editor-link";
import { useAccountStore } from "@/stores/account-store";
import { mayCloseDocument, registerDocumentHandle, requestCloseDocument, useOpenDocumentsStore, type OpenDocument } from "@/stores/open-documents-store";

/** How long a sign-out, a closing window or the lock waits; whoever calls has a limit of its own, too. */
const FLUSH_SAVE_MS = 5000;
/** How long before the editor loses its access the user hears of it. */
const WARN_BEFORE_MS = 10 * 60_000;

/** The editor's origin; its address may be a path on this webmail's own. */
function originOf(url: string): string | null {
  try {
    return new URL(url, window.location.href).origin;
  } catch {
    return null;
  }
}

/**
 * Every document open in this window, each in a frame of its own (#425, #2311). A frame
 * loads again when it moves in the page, so they all stay here, in the layout, laid over
 * the tab, window or page that shows them: a sheet keeps its cell behind other tabs, in
 * the other pane, and while the standard layout stands in for a narrow window.
 */
export function DocumentHost() {
  const documents = useOpenDocumentsStore((s) => s.documents);
  useQuietFrames("[data-document-frame] iframe");
  // Signed out of, removed, or waiting for a new sign-in: its documents go, in every layout. They were saved before.
  const accounts = useAccountStore((s) => s.accounts);
  useEffect(() => {
    const { documents: open, question: asked, close } = useOpenDocumentsStore.getState();
    for (const { key, doc } of open) {
      if (accounts.some((account) => account.id === doc.login && !account.awaitingSignIn)) continue;
      if (asked?.key === key) asked.answer(false);
      close(key);
    }
  }, [accounts, documents]);
  return (
    <>
      {/* By key, not by when they were opened: React moves nodes to follow a list's order. */}
      {[...documents].sort((a, b) => (a.key < b.key ? -1 : 1)).map((entry) => <DocumentFrame key={entry.key} entry={entry} />)}
    </>
  );
}

interface Launch {
  url: string;
  readOnly: boolean;
  /** When the editor's access ends. */
  endsAt: number;
}

type Stage = "claiming" | "elsewhere" | "loading" | "shown" | "failed";

function DocumentFrame({ entry }: { entry: OpenDocument }) {
  const { key, doc, place, pane } = entry;
  const t = useTranslations("documents");
  const tFiles = useTranslations("files");
  const format = useFormatter();
  const locale = useLocale();
  // The editor turns print and export off itself (CheckFileInfo); without
  // downloads the frame may not start one either.
  const downloadsOff = useStrictestDevices().noDownloads;
  const overlay = place === "overlay";
  const box = useViewportBox(overlay ? null : pane);
  const frameId = useId();
  const [stage, setStage] = useState<Stage>("claiming");
  /** Counts up with each opening of the document here: a new frame, and a new token. */
  const [generation, setGeneration] = useState(0);
  const [launch, setLaunch] = useState<Launch | null>(null);
  const [ending, setEnding] = useState<"soon" | "over" | null>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const linkRef = useRef<EditorLink | null>(null);
  const submittedRef = useRef(false);
  const frameName = `bulwark-document${frameId.replace(/\W/g, "")}-${generation}`;

  const close = useCallback(() => void requestCloseDocument(key, { inPlace: overlay }), [key, overlay]);
  const focusFrame = useCallback(() => {
    if (!frameRef.current) return;
    wakeFrame(frameRef.current);
    frameRef.current.focus();
  }, []);

  // One editor per document, over all windows: the server has no locks, and two would
  // write over each other.
  useEffect(() => {
    let gone = false;
    const { claimed, release } = claimDocument(key);
    void claimed.then((ok) => { if (!gone) setStage(ok ? "loading" : "elsewhere"); });
    return () => {
      gone = true;
      release();
      announceDocumentClosed(key);
    };
  }, [key, generation]);

  // The launch: a token for this document only, posted to the editor in a form the way
  // WOPI has it. It stays in that request, and in the editor.
  const { kind, id, owner, login, name, type, size } = doc;
  useEffect(() => {
    if (stage !== "loading") return;
    let gone = false;
    submittedRef.current = false;
    void (async () => {
      try {
        // The document's own login, whichever is active. Signed out, it opens through no other.
        const slot = useAccountStore.getState().getAccountById(login)?.cookieSlot;
        if (typeof slot !== "number") throw new Error("its login is not here");
        const res = await apiFetch("/api/wopi/launch", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-JMAP-Cookie-Slot": String(slot) },
          body: JSON.stringify(kind === "attachment"
            ? { blobId: id, name, type, size, accountId: owner, lang: locale }
            : { fileId: id, accountId: owner, lang: locale }),
        });
        if (!res.ok) throw new Error(`launch failed (${res.status})`);
        const data = (await res.json()) as { url: string; accessToken: string; accessTokenTtl: number; readOnly: boolean };
        if (gone || submittedRef.current || !frameRef.current) return;
        submittedRef.current = true;
        const origin = originOf(data.url);
        if (!origin) throw new Error("no address for the editor");
        linkRef.current = new EditorLink({ frame: () => frameRef.current?.contentWindow ?? null, origin, readOnly: data.readOnly, onClose: close });
        postToFrame(data.url, frameName, { access_token: data.accessToken, access_token_ttl: String(data.accessTokenTtl) });
        setLaunch({ url: data.url, readOnly: data.readOnly, endsAt: data.accessTokenTtl });
        setEnding(null);
      } catch (error) {
        console.error("Opening a document failed:", error);
        if (!gone) setStage("failed");
      }
    })();
    return () => { gone = true; };
    // The name and size only describe it: a renamed document is no other one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, generation, kind, id, owner, login, locale]);

  // What the editor says, and when somebody goes into it: the page only sees the focus leave.
  useEffect(() => {
    if (!launch) return;
    const onMessage = (event: MessageEvent) => { linkRef.current?.receive(event); };
    let check: ReturnType<typeof setTimeout> | undefined;
    const onBlur = () => {
      check = setTimeout(() => { if (document.activeElement === frameRef.current && !frameRef.current?.inert) linkRef.current?.noteFocus(); }, 0);
    };
    window.addEventListener("message", onMessage);
    window.addEventListener("blur", onBlur);
    return () => {
      clearTimeout(check);
      window.removeEventListener("message", onMessage);
      window.removeEventListener("blur", onBlur);
    };
  }, [launch]);

  // Closing, signing out, quitting and the lock save it first, or say that they couldn't.
  const nameRef = useRef(name);
  nameRef.current = name;
  useEffect(() => {
    if (!launch) return;
    const save = (timeoutMs: number) => linkRef.current?.save(timeoutMs) ?? Promise.resolve("saved" as const);
    const stopHandle = registerDocumentHandle(key, { save, focus: focusFrame });
    const stopFlush = launch.readOnly ? () => {} : registerDocumentFlush(() => nameRef.current, async () => {
      if (await save(FLUSH_SAVE_MS) !== "saved") throw new Error("The document was not saved");
    });
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      // The lock saved what it could; the desktop app saves before it closes a window.
      if (isAppLockedNow() || getDesktopBridge()?.lifecycle || (linkRef.current?.status() ?? "clean") === "clean") return;
      void save(FLUSH_SAVE_MS);
      event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      stopHandle();
      stopFlush();
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [key, launch, focusFrame]);

  // The editor's access ends some hours after opening. It is never opened anew by itself:
  // that would drop what isn't saved.
  const endsAt = launch?.endsAt;
  useEffect(() => {
    if (!endsAt) return;
    const now = Date.now();
    const soon = setTimeout(() => setEnding("soon"), Math.max(0, endsAt - WARN_BEFORE_MS - now));
    const over = setTimeout(() => setEnding("over"), Math.max(0, endsAt - now));
    return () => {
      clearTimeout(soon);
      clearTimeout(over);
    };
  }, [endsAt]);
  const [reopening, setReopening] = useState(false);
  const reopen = async () => {
    setReopening(true);
    const mayClose = await mayCloseDocument(key, FLUSH_SAVE_MS, { inPlace: true });
    setReopening(false);
    if (!mayClose) return;
    linkRef.current = null;
    setLaunch(null);
    setStage("claiming");
    setGeneration((n) => n + 1);
  };

  // Another window was asked for this document: it is here, so this one comes to the front.
  useEffect(() => onShowDocument(key, () => {
    focusFrame();
    getDesktopBridge()?.windows?.focus?.();
    window.focus();
  }), [key, focusFrame]);

  const trapRef = useFocusTrap({ isActive: overlay, restoreFocus: true, ...(overlay ? { onEscape: close } : {}) });
  useCloseOnBack({ onBack: close, active: overlay && entry.closeOnBack === true, shouldHold: () => (linkRef.current?.status() ?? "clean") !== "clean" });

  const shown = overlay || box !== null;
  const titleId = `${frameId}-title`;
  const question = useOpenDocumentsStore((s) => (s.question?.key === key ? s.question : null));
  const askHere = !!question?.inPlace && shown;
  // Where it was closed: the line that offers to reopen it, else its title row.
  const askInEnding = askHere && !!ending && reopening;
  const questionText = {
    title: t("close_title", { name: question?.name ?? "" }),
    message: question ? t(question.outcome === "failed" ? "unsaved_failed" : "unsaved_unknown") : "",
    confirmText: t("close_anyway"),
    cancelText: t("keep_open"),
    variant: "destructive" as const,
  };
  const inlineQuestion = askHere && (
    <InlineQuestion
      {...questionText}
      onAnswer={(yes) => {
        question.answer(yes);
        if (!yes) focusFrame();
      }}
      className="shrink-0 border-b border-border px-4"
      testId="document-close-question"
    />
  );
  return (
    <>
    <div
      ref={trapRef}
      data-document-frame={key}
      {...(overlay ? { role: "dialog", "aria-modal": true, "aria-labelledby": titleId } : {})}
      className={cn("fixed flex-col bg-background", shown ? "flex" : "hidden", overlay && "inset-0 z-[100] pt-[var(--titlebar-inset)]")}
      style={!overlay && box ? { top: box.top, left: box.left, width: box.width, height: box.height } : undefined}
    >
      {!askInEnding && inlineQuestion}
      {overlay && (!askHere || askInEnding) && (
        <div data-window-top-row="" className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border px-4">
          <h2 id={titleId} className="truncate text-sm font-medium text-foreground">{name}</h2>
          <IconButton label={tFiles("office_close")} onClick={close}><X /></IconButton>
        </div>
      )}
      {askInEnding ? inlineQuestion : ending && (
        <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-muted px-4 py-2 text-sm text-foreground">
          <span className="min-w-0 flex-1">
            {ending === "over" ? t("access_over") : t("access_ends", { time: format.dateTime(new Date(endsAt ?? 0), { hour: "numeric", minute: "numeric" }) })}
          </span>
          <Button size="sm" onClick={() => void reopen()} disabled={reopening}>{t(ending === "over" ? "reopen" : "save_reopen")}</Button>
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        {stage === "elsewhere" || stage === "failed" ? (
          <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
            <p className="text-base font-medium text-foreground">{stage === "failed" ? tFiles("office_error") : t("elsewhere_title", { name })}</p>
            {stage === "elsewhere" && <p className="max-w-md text-sm text-muted-foreground">{t("elsewhere_body")}</p>}
            <Button onClick={() => { setStage("claiming"); setGeneration((n) => n + 1); }}>{t("try_again")}</Button>
          </div>
        ) : (
          <>
            {stage !== "shown" && (
              <div role="status" className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                {tFiles("office_loading")}
              </div>
            )}
            <iframe
              key={generation}
              ref={frameRef}
              name={frameName}
              title={name}
              className={cn("h-full w-full border-0", stage !== "shown" && "invisible")}
              onLoad={(event) => {
                if (!submittedRef.current) return;
                quietWhileTyping(event.currentTarget);
                setStage("shown");
              }}
              sandbox={`allow-scripts allow-same-origin allow-forms allow-popups${downloadsOff ? "" : " allow-downloads"} allow-modals`}
              referrerPolicy="no-referrer"
              allow="clipboard-read; clipboard-write"
            />
          </>
        )}
      </div>
    </div>
    <ConfirmDialog isOpen={!!question && !askHere} onClose={() => question?.answer(false)} onConfirm={() => question?.answer(true)} {...questionText} />
    </>
  );
}

/** Posts `fields` to `url` in the frame called `target`, and leaves nothing of it in the page. */
function postToFrame(url: string, target: string, fields: Record<string, string>): void {
  const form = document.createElement("form");
  form.action = url;
  form.method = "POST";
  form.target = target;
  form.hidden = true;
  for (const [name, value] of Object.entries(fields)) {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = name;
    input.value = value;
    form.append(input);
  }
  document.body.append(form);
  form.submit();
  form.remove();
}
