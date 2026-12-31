"use client";

import "@/components/email/email-content.css";
import { useState } from "react";
import { escapeHtml } from "@/lib/html-escape";
import { useTranslations } from "next-intl";
import { Paperclip, Download } from "@/components/icons";
import { cn } from "@/lib/cn";
import { saveBlobAs } from "@/lib/download-guard";
import { restrictMediaControls } from "@/lib/device-frame";
import { sanitizeEmailBodyForIframe } from "@/lib/email-sanitization";
import { attachmentFrameDocument } from "@/lib/attachment-frame-document";
import { messagePrintHtml } from "@/components/email/message-print-fields";
import { htmlDirection } from "@/lib/text-direction";
import { turnOffLinks, type LinksOffText } from "@/lib/phishing-links";
import { formatDateTime } from "@/lib/date-format";
import { displayText } from "@/lib/bidi";
import { shownFileName } from "@/lib/attachment-name";
import { AttachmentNameText } from "@/components/email/attachment-name-text";
import { isFilePreviewable } from "@/lib/file-preview";
import { shownSenderName } from "@/lib/sender-name";
import { useSettingsStore } from "@/stores/settings-store";
import type { TimeFormat } from "@/stores/settings-state";
import type { MessagePrintFields } from "@/components/email/message-print";
import { useRemoteContentHeldBackAnywhere } from "@/hooks/use-third-party-mode";
import { useRemoteContentProxyBase } from "@/hooks/use-remote-content-proxy";
import { ROW_ITEM_ATTR, ROW_MORE_ATTR, useFirstRowLimit } from "@/hooks/use-first-row-limit";

// A parsed message/rfc822 (.eml), as produced by postal-mime. Only the fields
// this preview renders or prints are typed.
export type ParsedEml = {
  subject?: string;
  from?: { name?: string; address?: string };
  to?: Array<{ name?: string; address?: string }>;
  cc?: Array<{ name?: string; address?: string }>;
  date?: string;
  html?: string;
  text?: string;
  attachments?: Array<EmlAttachment>;
};

export type EmlAttachment = { filename?: string; mimeType?: string; content?: ArrayBuffer | Uint8Array };

function formatAddress(a?: { name?: string; address?: string }): string {
  if (!a) return "";
  const name = shownSenderName(a.name, a.address);
  if (name && a.address && name !== a.address) return `${name} <${a.address}>`;
  return a.address || name;
}

// The attachment's account isn't known. Respect every account's restrictions
// and keep pictures off when the originless preview can't use the proxy (#1021).
export function usePreviewRemoteContentBlocked() {
  const held = useRemoteContentHeldBackAnywhere();
  const proxied = useRemoteContentProxyBase() !== null;
  return useSettingsStore((state) => state.externalContentPolicy) !== "allow" || held || proxied;
}

// Renders a .eml attachment like an email: header (from/to/subject/date) + the
// body, plus the message's own attachments. The body is sanitized with
// DOMPurify AND rendered in a fully-locked sandbox iframe (sandbox="" - no
// scripts, no same-origin), so a script-bearing .eml can never execute in our
// origin. Remote content is blocked unless the user allows it everywhere:
// there is no per-message "load" here. Parsing happens in the caller
// (FilePreviewModal); this is pure presentation. An attachment the preview
// can show - often another message: a certified-mail (PEC) envelope wraps the
// original, and a forwarded PEC wraps that envelope - opens through
// onOpenAttachment, with download beside it.
export function EmlPreview({ message, onOpenAttachment, linksOff, downloadsOff = false, printOff = false, fill = false }: {
  message: ParsedEml;
  onOpenAttachment?: (attachment: EmlAttachment) => void;
  /** Attached to a message reported as phishing: links are off. */
  linksOff?: boolean;
  /** A device policy turned downloads off: attachments only preview. */
  downloadsOff?: boolean;
  /** A device policy turned printing off. */
  printOff?: boolean;
  /** Takes the whole place it is in, as in a tab. */
  fill?: boolean;
}) {
  const t = useTranslations("email_viewer");
  const tPhishing = useTranslations("phishing_report");
  const blockRemote = usePreviewRemoteContentBlocked();
  const tFiles = useTranslations("files");
  const timeFormat = useSettingsStore((state) => state.timeFormat);

  // The direction of a wrapper we control follows the first strong character,
  // matching the main viewer.
  const clean = message.html ? restrictMediaControls(sanitizeEmailBodyForIframe(message.html, blockRemote).html, downloadsOff) : "";
  const body = message.html
    ? `<div dir="${htmlDirection(clean)}">${linksOff
      ? turnOffLinks(clean, { title: tPhishing("link_off"), note: tPhishing("link_off_note") })
      : clean}</div>`
    : message.text
      ? `<div dir="${htmlDirection(escapeHtml(message.text))}" style="white-space:pre-wrap;word-break:break-word;margin:0;padding:8px">${escapeHtml(message.text)}</div>`
      : "";
  // The reader's font, for a plain-text body and as the
  // default under an HTML one.
  const bodyStyle = `<style>body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;font-size:0.9375rem;line-height:1.6;color:#1a1a1a}</style>`;
  // The strict CSP is the network backstop for whatever the DOM walk misses.
  const bodyDoc = body ? attachmentFrameDocument(body, blockRemote, { noPrint: printOff, noDownloads: downloadsOff }, bodyStyle) : "";

  // Every part is listed: this preview can't show cid: images in the body.
  const attachments = message.attachments ?? [];
  const [expanded, setExpanded] = useState(false);
  const row = useFirstRowLimit(attachments.length, !expanded);
  const limit = expanded ? null : row.limit;
  const shown = limit === null ? attachments : attachments.slice(0, limit);
  const hidden = limit === null ? [] : attachments.slice(limit);
  const rowItem = { [ROW_ITEM_ATTR]: "" };

  // A header line without a clear address can leave nothing to show.
  const recipients = (message.to ?? []).map(formatAddress).filter(Boolean).join(", ");

  const downloadAttachment = (att: EmlAttachment) => {
    if (!att.content) return;
    // content is a real ArrayBuffer/Uint8Array at runtime; cast for the strict
    // BlobPart lib type (Uint8Array<ArrayBufferLike> vs ArrayBuffer).
    saveBlobAs(new Blob([att.content as BlobPart], { type: att.mimeType || "application/octet-stream" }), att.filename || "attachment", { kind: "attachment" });
  };

  return (
    <div
      className={cn("w-full max-h-full overflow-auto bg-background", fill ? "h-full p-6" : "max-w-3xl self-start rounded-lg p-4")}
      onClick={(e) => e.stopPropagation()}
    >
      <h2 className="text-lg font-semibold text-foreground break-words">{displayText(message.subject)}</h2>
      <div className="mt-2 space-y-0.5 text-sm text-muted-foreground border-b border-border pb-3">
        {message.from && (
          <div><span className="font-medium text-foreground">{t("from")}: </span><bdi>{formatAddress(message.from) || t("unknown_sender")}</bdi></div>
        )}
        {recipients && (
          <div><span className="font-medium text-foreground">{t("to")}: </span><bdi>{recipients}</bdi></div>
        )}
        {message.date && (
          <div><span className="font-medium text-foreground">{t("date")}: </span>{formatDateTime(message.date, timeFormat, { weekday: "short", year: "numeric", month: "short", day: "numeric" })}</div>
        )}
      </div>
      {/* The message's own attachments, right under its header and above
          the body, on one line; the rest behind "Show N more". */}
      {attachments.length > 0 && (
        <div className="border-b border-border py-3" data-eml-attachments="">
          <div className="text-xs font-medium text-muted-foreground mb-2">{t("attachments")}</div>
          <div ref={row.ref} className="flex flex-wrap items-center gap-2">
            {shown.map((att, i) => {
              const name = att.filename ? shownFileName(att.filename) : "attachment";
              const opens = !!onOpenAttachment && !!att.content && isFilePreviewable(att.filename, att.mimeType);
              if (!opens && downloadsOff) {
                return (
                  <span key={i} {...rowItem} className="flex items-center gap-2 px-3 py-1.5 rounded-md text-sm bg-muted text-muted-foreground">
                    <Paperclip className="w-3 h-3 flex-shrink-0" />
                    <AttachmentNameText name={name} className="max-w-[200px]" />
                  </span>
                );
              }
              if (!opens) {
                return (
                  <button
                    key={i}
                    {...rowItem}
                    type="button"
                    onClick={() => downloadAttachment(att)}
                    title={t("download")}
                    className="flex items-center gap-2 px-3 py-1.5 rounded-md text-sm bg-muted text-foreground hover:bg-muted/70"
                  >
                    <Paperclip className="w-3 h-3 flex-shrink-0" />
                    <AttachmentNameText name={name} className="max-w-[200px]" />
                    <Download className="w-3 h-3 flex-shrink-0 text-muted-foreground" />
                  </button>
                );
              }
              return (
                <div key={i} {...rowItem} className="flex items-center rounded-md text-sm bg-muted text-foreground">
                  <button
                    type="button"
                    onClick={() => onOpenAttachment(att)}
                    title={tFiles("preview")}
                    className="flex items-center gap-2 ps-3 pe-2 py-1.5 rounded-s-md hover:bg-muted/70"
                  >
                    <Paperclip className="w-3 h-3 flex-shrink-0" />
                    <AttachmentNameText name={name} className="max-w-[200px]" />
                  </button>
                  {!downloadsOff && (
                  <button
                    type="button"
                    onClick={() => downloadAttachment(att)}
                    title={t("download")}
                    aria-label={`${t("download")} ${name}`}
                    className="ps-1 pe-3 py-1.5 rounded-e-md hover:bg-muted/70"
                  >
                    <Download className="w-3 h-3 text-muted-foreground" />
                  </button>
                  )}
                </div>
              );
            })}
            {hidden.length > 0 && (
              <button
                type="button"
                {...{ [ROW_MORE_ATTR]: "" }}
                onClick={() => setExpanded(true)}
                className="px-3 py-1.5 rounded-md text-sm text-primary hover:bg-muted"
              >
                {t("attachments_show_more", { count: hidden.length })}
              </button>
            )}
            {expanded && (
              <button
                type="button"
                onClick={() => setExpanded(false)}
                className="px-3 py-1.5 rounded-md text-sm text-primary hover:bg-muted"
              >
                {t("attachments_show_fewer")}
              </button>
            )}
          </div>
        </div>
      )}
      {bodyDoc && (
        <iframe
          title={displayText(message.subject) || "email"}
          sandbox=""
          srcDoc={bodyDoc}
          className="w-full min-h-[55vh] mt-3 rounded bg-white"
        />
      )}
    </div>
  );
}

/**
 * An attached message as it prints (printMessageInWindow): the header the
 * preview shows, Cc when there is one, the attachments' names, and the body
 * re-sanitized for a printout without iframe isolation, like the reader's
 * (message-print-fields.ts). Text fields are unescaped.
 */
export function emlPrintFields(message: ParsedEml, options: {
  blockRemote: boolean;
  /** What the preview's header calls a message without a subject. */
  fallbackSubject: string;
  unknownSender: string;
  timeFormat: TimeFormat;
  /** Attached to a message reported as phishing: its links are off. */
  linksOff?: LinksOffText;
}): MessagePrintFields {
  const html = message.html ? messagePrintHtml(sanitizeEmailBodyForIframe(message.html, options.blockRemote).html) : null;
  const plain = html === null;
  const bodyHtml = html !== null
    ? (options.linksOff ? turnOffLinks(html, options.linksOff) : html)
    : escapeHtml(message.text ?? "");
  return {
    subject: displayText(message.subject).trim() || options.fallbackSubject,
    sender: formatAddress(message.from) || options.unknownSender,
    to: (message.to ?? []).map(formatAddress).filter(Boolean).join(", "),
    cc: (message.cc ?? []).map(formatAddress).filter(Boolean).join(", "),
    date: message.date ? formatDateTime(message.date, options.timeFormat, { weekday: "short", year: "numeric", month: "short", day: "numeric" }) : "",
    attachments: (message.attachments ?? []).map((att) => (att.filename ? shownFileName(att.filename) : "attachment")).join(", "),
    bodyHtml,
    plain,
  };
}
