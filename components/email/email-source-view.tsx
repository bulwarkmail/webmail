"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Copy, Download, X } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { PaneSpinner } from "@/components/ui/spinner";
import { useEmailExport } from "@/hooks/use-message-file-actions";
import { useOwnsKeyboard } from "@/hooks/use-pane-context";
import { copyWithToast } from "@/lib/clipboard";
import { cn } from "@/lib/cn";
import { formatFileSize } from "@/lib/file-size";
import type { Email } from "@/lib/jmap/types";
import { isAppShortcutBlocked, isMailCovered } from "@/lib/keyboard";
import type { EmailBlobContext } from "@/stores/email/types";

/** More than this is cut on screen; Copy and Export have the whole message. */
export const SOURCE_DISPLAY_LIMIT = 2 * 1024 * 1024;
const LINES_PER_BLOCK = 100;

/**
 * The source in blocks of lines: the browser lays out only those near the view, so a message
 * of megabytes opens at once. None ends on an empty line, which would not show there.
 */
export function sourceBlocks(text: string): string[] {
  const lines = text.split(/\r\n|\r|\n/);
  const blocks: string[] = [];
  for (let from = 0; from < lines.length;) {
    let to = Math.min(from + LINES_PER_BLOCK, lines.length);
    while (to < lines.length && lines[to - 1] === "") to++;
    blocks.push(lines.slice(from, to).join("\n"));
    from = to;
  }
  return blocks;
}

type SourceState = { status: "loading" } | { status: "ready"; text: string } | { status: "error" };

interface EmailSourceViewProps {
  email: Email;
  /** The login and account the message is read through. */
  source: EmailBlobContext;
  onClose: () => void;
  /** Saves the .eml, as "Export as .eml" does. */
  onExport?: () => void;
  /** The reader's whole area is the source's; else it is one message of a conversation. */
  fill?: boolean;
}

/**
 * "View source": the message exactly as the server holds it (Gmail's "Show original"), in
 * the place of its body.
 */
export function EmailSourceView({ email, source, onClose, onExport, fill = false }: EmailSourceViewProps) {
  const t = useTranslations("email_viewer");
  const tNotifications = useTranslations("notifications");
  const tCommon = useTranslations("common");
  const exportEmail = useEmailExport();
  const [state, setState] = useState<SourceState>({ status: "loading" });
  const rootRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const { client, accountId } = source;
  const { blobId } = email;

  useEffect(() => {
    if (!blobId || !client) {
      setState({ status: "error" });
      return;
    }
    let cancelled = false;
    setState({ status: "loading" });
    client.fetchBlob(blobId, "message.eml", "message/rfc822", accountId)
      .then((blob) => blob.text())
      .then((text) => { if (!cancelled) setState({ status: "ready", text }); })
      .catch((error) => {
        console.error("Failed to load the message source:", error);
        if (!cancelled) setState({ status: "error" });
      });
    return () => { cancelled = true; };
  }, [blobId, client, accountId]);

  // Escape goes back to the message, before the page takes it to close the message.
  const ownsKeyboard = useOwnsKeyboard();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!ownsKeyboard) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || isAppShortcutBlocked(event) || isMailCovered()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closeRef.current();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [ownsKeyboard]);

  // The arrows and Page Down scroll the source, as they did in the message.
  const ready = state.status === "ready";
  useEffect(() => {
    if (!ready || !ownsKeyboard) return;
    textRef.current?.focus({ preventScroll: true });
    if (!fill) rootRef.current?.scrollIntoView?.({ block: "nearest" });
    // Only as it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  const text = state.status === "ready" ? state.text : "";
  const truncated = text.length > SOURCE_DISPLAY_LIMIT;
  const blocks = useMemo(() => (text ? sourceBlocks(text.slice(0, SOURCE_DISPLAY_LIMIT)) : []), [text]);

  const actions = [
    { icon: Copy, label: t("copy_source"), disabled: !ready, run: () => void copyWithToast(text, { copied: tNotifications("source_copied"), failed: t("source_copy_failed") }) },
    { icon: Download, label: t("export_email"), disabled: false, run: onExport ?? (() => void exportEmail(email, undefined, source)) },
  ];

  return (
    <div ref={rootRef} data-message-source="" className={cn("@container/source flex flex-col bg-background text-foreground", fill && "min-h-48 flex-1")}>
      <div className="flex min-h-10 shrink-0 items-center gap-1 border-b border-border ps-4 pe-2 lg:ps-6 lg:pe-4">
        <h3 className="me-auto min-w-0 truncate text-sm font-medium">{t("email_source")}</h3>
        {actions.map(({ icon: Icon, label, disabled, run }) => (
          <Button key={label} variant="ghost" size="sm" className="gap-1.5" disabled={disabled} onClick={run} aria-label={label} title={label}>
            <Icon className="h-4 w-4" aria-hidden="true" />
            <span className="hidden @lg/source:inline">{label}</span>
          </Button>
        ))}
        <IconButton label={tCommon("close")} onClick={onClose}><X /></IconButton>
      </div>
      {state.status === "loading" ? (
        <PaneSpinner label={t("source_loading")} className="min-h-40" />
      ) : state.status === "error" ? (
        <p role="alert" className="px-4 py-3 text-sm text-destructive lg:px-6">{t("source_load_failed")}</p>
      ) : (
        <>
          {truncated && (
            <p className="shrink-0 px-4 pt-3 text-sm text-muted-foreground lg:px-6">
              {t("source_truncated", { size: formatFileSize(SOURCE_DISPLAY_LIMIT) })}
            </p>
          )}
          <div
            ref={textRef}
            role="region"
            aria-label={t("email_source")}
            tabIndex={0}
            dir="ltr"
            data-testid="email-source"
            // Paging and find in message take the reader's scrolling area.
            data-reader-scroll={fill ? "" : undefined}
            className={cn("select-text overflow-auto overscroll-contain whitespace-pre-wrap break-words px-4 py-3 font-mono text-xs outline-hidden lg:px-6", fill ? "min-h-0 flex-1" : "max-h-[70dvh]")}
          >
            {blocks.map((block, i) => (
              <div key={i} className="[contain-intrinsic-size:auto_100rem] [content-visibility:auto]">{block}</div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
