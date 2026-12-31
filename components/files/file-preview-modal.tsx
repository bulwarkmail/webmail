"use client";

import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { useTranslations } from "next-intl";
import { Download, ExternalLink, FitWidth, Printer, Search, ZoomIn, ZoomOut } from "@/components/icons";
import { Spinner } from "@/components/ui/spinner";
import { PreviewShell, useBackdropClose, type PreviewAction, type PreviewLayer, type PreviewNeighbours } from "@/components/files/preview-shell";
import { PdfController } from "@/components/files/pdf-controller";
import { PdfPageField, PdfSearch, PdfView, usePdfState } from "@/components/files/pdf-view";
import { cn } from "@/lib/cn";
import { ZoomableImage } from "@/components/files/zoomable-image";
import { getFilePreviewKind, imageBlobUrl, imageDataUrl, isInlineSafeBlob, previewBlobType, toInertBlob } from "@/lib/file-preview";
import { Button } from "@/components/ui/button";
import { EmlPreview, emlPrintFields, usePreviewRemoteContentBlocked, type EmlAttachment, type ParsedEml } from "@/components/files/eml-preview";
import { FilePreviewPluginSection } from "@/components/files/file-preview-plugin-section";
import { canOpenUrlInNewWindow } from "@/lib/standalone-display";
import { saveBlobAs } from "@/lib/download-guard";
import { emailExportFilename } from "@/lib/download-filename";
import type { Email } from "@/lib/jmap/types";
import { DEVICE_ACCOUNT_ATTR, noMediaSavingProps, restrictMediaControls } from "@/lib/device-frame";
import { deviceSubjectOf } from "@/lib/device-policy";
import { useDevicePolicy, useStrictestDevices } from "@/hooks/use-device-policy";
import { Watermark, useWatermarkText } from "@/components/device/watermark";
import { shownFileName } from "@/lib/attachment-name";
import { inlinePieces } from "@/lib/markdown-inline";
import { sanitizeEmailBodyForIframe } from "@/lib/email-sanitization";
import { attachmentFrameDocument } from "@/lib/attachment-frame-document";
import { turnOffLinks, type LinksOffText } from "@/lib/phishing-links";
import { useSettingsStore } from "@/stores/settings-store";
import { useCloseOnBack } from "@/hooks/use-close-on-back";
import type { FileResourceView } from "@/lib/plugin-types";
import { printPdfUrl } from "@/lib/print-pdf";
import { printFile } from "@/lib/print-file";
import { printMessageInWindow } from "@/components/email/message-print-window";
import { printLabels } from "@/components/email/conversation-print";

/**
 * The sanitised body of an HTML attachment: what the preview shows and Print
 * prints. The preview is a document for a fully locked frame (sandbox="",
 * srcdoc): the sender's markup sanitised like a mail body, remote content
 * blocked under the same setting, and a CSP as the network backstop. It used
 * to be shown from a text/html blob: URL, which is a document of the webmail
 * origin: a link inside the sandboxed frame resolved to that URL, and dragging
 * or copying it into a new tab ran the sender's script as the webmail
 * (the mechanism of GHSA-xvjh-v9c6-qcvc), while nothing sanitised it or
 * stopped its remote images and meta refreshes.
 */
function htmlAttachmentBody(html: string, blockRemote: boolean, linksOff?: LinksOffText): string {
  const clean = sanitizeEmailBodyForIframe(html, blockRemote).html;
  // An attachment of a message reported as phishing: its links are off too.
  return linksOff ? turnOffLinks(clean, linksOff) : clean;
}

/**
 * A message attached without a file name gets one made up from its type or
 * the download fallback: "Email.eml", "attachment".
 */
function isUnnamedMessagePart(name: string): boolean {
  return /^(attachment|email|download)(\.eml)?$/i.test(name.trim());
}

interface FilePreviewModalProps {
  name: string;
  onClose: () => void;
  onDownload: () => Promise<void> | void;
  getFileContent: () => Promise<{ blob: Blob; contentType: string }>;
  /** The previewed file as plugins see it (file-preview-section). */
  file?: FileResourceView | null;
  /** The previous and next file of the folder, for ←/→. */
  neighbours?: PreviewNeighbours;
  /** The file is an attachment of a message reported as phishing: links in it are off. */
  linksOff?: boolean;
  /**
   * Whose device policy applies (Organisation > Devices): the signed-in
   * account the file or message belongs to. Left out: the strictest of the
   * accounts signed in here.
   */
  policyAccount?: string | { sourceClientAccountId?: string | null } | null;
  /**
   * What the app itself does with this kind of file, as a labelled button in
   * the header: "Import to a mail folder…" for a saved message, "Import into
   * contacts…" for a .csv (pim-p2-7).
   */
  extraAction?: { label: string; onClick: () => void };
  /**
   * Bring up the print dialog once the PDF is on screen: a plugin printing a
   * PDF it made (api.ui.print with `pdf`). Not while the organisation turns
   * printing off.
   */
  autoPrint?: boolean;
  /**
   * Who opened the file, when it wasn't the user: shown under the name
   * ("Opened by the plugin X", for a file a plugin opened or printed).
   */
  source?: string;
  /** Over plugin dialogs, for a file a plugin opened, or in a pane of its own (PreviewShell's `layer`). */
  layer?: PreviewLayer;
  nested?: boolean;
}

const noClose = () => {};

function SimpleMarkdown({ content, containerRef }: { content: string; containerRef?: React.Ref<HTMLDivElement> }) {
  const lines = content.split("\n");
  const elements: React.ReactNode[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Headers
    if (line.startsWith("### ")) {
      elements.push(<h3 key={i} className="text-lg font-semibold mt-4 mb-2">{processInline(line.slice(4))}</h3>);
    } else if (line.startsWith("## ")) {
      elements.push(<h2 key={i} className="text-xl font-semibold mt-5 mb-2">{processInline(line.slice(3))}</h2>);
    } else if (line.startsWith("# ")) {
      elements.push(<h1 key={i} className="text-2xl font-bold mt-6 mb-3">{processInline(line.slice(2))}</h1>);
    } else if (line.startsWith("---") || line.startsWith("***")) {
      elements.push(<hr key={i} className="my-4 border-border" />);
    } else if (line.startsWith("- ") || line.startsWith("* ")) {
      elements.push(<li key={i} className="ms-4 list-disc">{processInline(line.slice(2))}</li>);
    } else if (/^\d+\. /.test(line)) {
      elements.push(<li key={i} className="ms-4 list-decimal">{processInline(line.replace(/^\d+\. /, ""))}</li>);
    } else if (line.startsWith("> ")) {
      elements.push(<blockquote key={i} className="border-s-4 border-border ps-4 italic text-muted-foreground my-2">{processInline(line.slice(2))}</blockquote>);
    } else if (line.startsWith("```")) {
      // Code block - collect until closing ```
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      elements.push(
        <pre key={i} className="bg-muted rounded p-3 my-2 overflow-x-auto text-sm font-mono">
          <code>{codeLines.join("\n")}</code>
        </pre>
      );
    } else if (line.trim() === "") {
      elements.push(<div key={i} className="h-2" />);
    } else {
      elements.push(<p key={i} className="my-1">{processInline(line)}</p>);
    }
  }

  return <div ref={containerRef} className="prose prose-sm dark:prose-invert max-w-none">{elements}</div>;
}

function processInline(text: string): React.ReactNode {
  // Process bold, italic, code inline
  const parts = inlinePieces(text).map((piece, key) => {
    switch (piece.kind) {
      case "bold": return <strong key={key}>{piece.text}</strong>;
      case "code": return <code key={key} className="bg-muted px-1 py-0.5 rounded text-sm font-mono">{piece.text}</code>;
      case "italic": return <em key={key}>{piece.text}</em>;
      default: return piece.text;
    }
  });
  return parts.length === 1 ? parts[0] : <>{parts}</>;
}

export function FilePreviewModal({ name, onClose, onDownload, getFileContent, file, neighbours, linksOff, policyAccount, extraAction, autoPrint, source, layer, nested }: FilePreviewModalProps) {
  const t = useTranslations("files");
  const tUx = useTranslations("ux_pim_files");
  const tCommon = useTranslations("common");
  const tViewer = useTranslations("email_viewer");
  const timeFormat = useSettingsStore((state) => state.timeFormat);
  // No downloads: no download button, no new tab, no save from the media
  // controls. No printing: no print button, and Ctrl+P does nothing. The
  // preview itself stays.
  const ownDevices = useDevicePolicy(policyAccount ?? undefined);
  const strictestDevices = useStrictestDevices();
  const devices = policyAccount === undefined ? strictestDevices : ownDevices;
  const downloadsOff = devices.noDownloads;
  const mediaControls = downloadsOff ? {
    controlsList: "nodownload",
    disableRemotePlayback: true,
    onContextMenu: (event: React.MouseEvent) => event.preventDefault(),
  } : {};
  const watermark = useWatermarkText(policyAccount ?? undefined, { strictest: policyAccount === undefined });
  const tPhishing = useTranslations("phishing_report");
  const linkOffTitle = tPhishing("link_off");
  const linkOffNote = tPhishing("link_off_note");
  // The same object while the texts are: a new one loads the file again.
  const linksOffText = useMemo<LinksOffText | undefined>(
    () => (linksOff ? { title: linkOffTitle, note: linkOffNote } : undefined),
    [linksOff, linkOffTitle, linkOffNote],
  );
  const [content, setContent] = useState<string | null>(null);
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [resolvedFileType, setResolvedFileType] = useState(() => getFilePreviewKind(name));
  const [pdf] = useState(() => new PdfController());
  const pdfState = usePdfState(pdf);
  const [canPrintPdfs, setCanPrintPdfs] = useState(true);
  // The Blob behind objectUrl when it may open as a top-level navigation.
  // Blob URLs inherit our origin, so opening a script-bearing type
  // (text/html, image/svg+xml, ...) in a new tab would execute it in-origin;
  // only a Blob typed from the inline-safe list opens (isInlineSafeBlob).
  const [newTabBlob, setNewTabBlob] = useState<Blob | null>(null);
  const [emlContent, setEmlContent] = useState<ParsedEml | null>(null);
  const [emlBlob, setEmlBlob] = useState<Blob | null>(null);
  // The PDF blob itself, kept alongside its object URL: pdf.js needs the
  // bytes, because fetching the blob: URL is blocked by CSP connect-src
  // (#871). The URL is what Print and "Open in new tab" use.
  const [pdfBlob, setPdfBlob] = useState<Blob | null>(null);
  // The sanitised body of an HTML attachment, which the preview's frame shows and Print prints.
  const [htmlBody, setHtmlBody] = useState<string | null>(null);
  // The image as its viewer shows it, for Print to make a data: URL of.
  const [imageBlob, setImageBlob] = useState<Blob | null>(null);
  // The rendered Markdown, which Print takes as it stands.
  const markdownRef = useRef<HTMLDivElement>(null);
  const blockRemote = usePreviewRemoteContentBlocked();
  // An attachment of the previewed .eml, shown in a preview of its own in
  // place of this one. It holds a Back entry of its own, so Escape and Back
  // close it first and come back here.
  const [nestedPreview, setNestedPreview] = useState<{ name: string; blob: Blob } | null>(null);

  // A PDF prints through the browser's own viewer. navigator.pdfViewerEnabled
  // says false on Android Chrome, which has none. iOS (and iPadOS, which calls
  // itself a Macintosh but has touch points) says true and prints only the
  // first page from a frame.
  useEffect(() => {
    const nav = navigator as Navigator & { pdfViewerEnabled?: boolean };
    const isIOS =
      /iPad|iPhone|iPod/.test(nav.userAgent) ||
      (nav.maxTouchPoints > 1 && /Macintosh/.test(nav.userAgent));
    if (isIOS) {
      setCanPrintPdfs(false);
    } else if (typeof nav.pdfViewerEnabled === "boolean") {
      setCanPrintPdfs(nav.pdfViewerEnabled);
    }
  }, []);

  // Back closes the preview instead of leaving Files.
  useCloseOnBack({ onBack: onClose, active: layer !== "pane" || nested === true });
  const closeFromBackdrop = useBackdropClose(layer === "pane" || layer === "area" ? noClose : onClose);

  const fileType = resolvedFileType;
  // The browser's own tab for it has no watermark, prints, and has its links on.
  const newTabAllowed = !devices.noDownloads && !devices.noPrint && !devices.watermark && !linksOff;
  // Through the browser's PDF viewer, from a frame of its own. Not on phones,
  // which have none, nor where the organisation turns printing off or asks for
  // its watermark: that viewer prints the file as it is.
  const canPrintPdf = fileType === "pdf" && canPrintPdfs && !devices.noPrint && !devices.watermark;
  // The other kinds print as a page of their own (lib/print-file.ts), an
  // attached message like one from the reader; on phones too. Not audio or
  // video.
  const canPrintFile = !devices.noPrint && (
    (fileType === "image" && !!imageBlob)
    || ((fileType === "text" || fileType === "markdown") && content !== null)
    || (fileType === "html" && htmlBody !== null)
    || (fileType === "eml" && !!emlContent)
  );

  useEffect(() => {
    let cancelled = false;
    let revokeUrl: string | null = null;

    setContent(null);
    setObjectUrl(null);
    setNewTabBlob(null);
    setEmlContent(null);
    setEmlBlob(null);
    setPdfBlob(null);
    setHtmlBody(null);
    setImageBlob(null);
    setLoading(true);
    setError(false);
    setResolvedFileType(getFilePreviewKind(name));

    async function load() {
      try {
        const { blob, contentType } = await getFileContent();

        if (cancelled) return;

        const previewType = getFilePreviewKind(name, contentType || blob.type);
  setResolvedFileType(previewType);

        if (previewType === "text" || previewType === "markdown") {
          const text = await blob.text();
          if (!cancelled) setContent(text);
        } else if (previewType === "html") {
          // Sanitised text in a srcdoc frame, like the .eml preview; never a
          // blob: URL of the sender's bytes (see htmlAttachmentBody).
          const text = await blob.text();
          if (!cancelled) setHtmlBody(htmlAttachmentBody(text, blockRemote, linksOffText));
        } else if (previewType === "eml") {
          // Parse the embedded message (postal-mime, dynamic-imported so it
          // stays off the bundle) and render it like an email via EmlPreview.
          const { default: PostalMime } = await import("postal-mime");
          const parsed = await new PostalMime().parse(await blob.arrayBuffer());
          if (!cancelled) {
            setEmlContent(parsed as ParsedEml);
            setEmlBlob(blob);
          }
        } else {
          // Re-type the blob to one its viewer can show; a blob: URL with a
          // type the browser cannot display is silently downloaded instead.
          const effectiveType = previewBlobType(name, contentType, blob.type);
          const typedBlob = blob.type !== effectiveType
            ? new Blob([blob], { type: effectiveType })
            : blob;
          // What a blob: URL is made from: a type from the inline-safe list
          // or octet-stream, whatever the file declared.
          const urlBlob = toInertBlob(typedBlob);
          // "Open image in new tab" loads the <img> URL as a document of its
          // own, so an image gets one that stays inert there: a sender's SVG
          // must not run script as the webmail origin (GHSA-xvjh-v9c6-qcvc).
          const url = previewType === "image"
            ? await imageBlobUrl(typedBlob)
            : URL.createObjectURL(urlBlob);
          if (cancelled) {
            URL.revokeObjectURL(url);
            return;
          }
          revokeUrl = url;
          setObjectUrl(url);
          // imageBlobUrl() mints the same type as urlBlob, or a data: URL for SVG.
          setNewTabBlob(url.startsWith("blob:") && isInlineSafeBlob(urlBlob) ? urlBlob : null);
          if (previewType === "pdf") setPdfBlob(urlBlob);
          if (previewType === "image") setImageBlob(typedBlob);
        }
      } catch {
        if (!cancelled) setError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();

    return () => {
      cancelled = true;
      if (revokeUrl) {
        URL.revokeObjectURL(revokeUrl);
      }
    };
  }, [getFileContent, name, blockRemote, linksOffText]);

  const openEmlAttachment = (att: EmlAttachment) => {
    if (!att.content) return;
    setNestedPreview({
      name: att.filename ? shownFileName(att.filename) : "attachment",
      // content is a real ArrayBuffer/Uint8Array at runtime; cast for the
      // strict BlobPart lib type, as EmlPreview's download does.
      blob: new Blob([att.content as BlobPart], { type: att.mimeType || "application/octet-stream" }),
    });
  };
  // Stable per attachment: the loader effect re-runs when it changes.
  const nestedContent = useMemo(
    () => nestedPreview
      ? async () => ({ blob: nestedPreview.blob, contentType: nestedPreview.blob.type })
      : null,
    [nestedPreview],
  );
  const downloadNested = () => {
    if (!nestedPreview) return;
    saveBlobAs(nestedPreview.blob, nestedPreview.name, { kind: "attachment", subject: policyAccount });
  };

  // A plugin's PDF to print: the dialog comes up once, when the file is here.
  const autoPrinted = useRef(false);
  useEffect(() => {
    if (!autoPrint || autoPrinted.current || loading || error || !objectUrl || !canPrintPdf) return;
    autoPrinted.current = true;
    void printPdfUrl(objectUrl, undefined, pdfBlob);
  }, [autoPrint, loading, error, objectUrl, canPrintPdf, pdfBlob]);

  const printRef = useRef<(() => void) | null>(null);
  const onKey = useCallback((e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "p") {
      printRef.current?.();
      return true;
    }
    if (e.key === "Escape" && pdf.get().searchOpen) {
      pdf.closeSearch();
      return true;
    }
    return pdf.key(e);
  }, [pdf]);

  // In place of this frame, not on top of it: one frame at a time takes
  // Escape and the arrows. This one keeps its state and its Back entry.
  if (nestedPreview && nestedContent) {
    return (
      <FilePreviewModal
        name={nestedPreview.name}
        onClose={() => setNestedPreview(null)}
        onDownload={downloadNested}
        getFileContent={nestedContent}
        linksOff={linksOff}
        policyAccount={policyAccount}
        layer={layer}
        nested
      />
    );
  }

  // An attached message that came without a file name of its own is called
  // by its subject, not "attachment", and saved under it.
  const emlSubject = fileType === "eml" && isUnnamedMessagePart(name) ? emlContent?.subject?.trim() || null : null;
  const download = () => {
    if (emlSubject && emlBlob) {
      const filename = emailExportFilename({ subject: emlSubject } as Email, { template: "{subject}" });
      saveBlobAs(emlBlob, filename, { kind: "attachment", subject: policyAccount });
      return;
    }
    void onDownload();
  };

  const printPreviewed = async () => {
    if (fileType === "eml" && emlContent) {
      printMessageInWindow(
        emlPrintFields(emlContent, { blockRemote, fallbackSubject: emlSubject ?? name, unknownSender: tViewer("unknown_sender"), timeFormat, linksOff: linksOffText }),
        { externalBlocked: blockRemote, watermark, labels: printLabels(tViewer) },
      );
    } else if (fileType === "image" && imageBlob) {
      let src: string;
      try {
        src = await imageDataUrl(imageBlob);
      } catch {
        return;
      }
      await printFile(name, { kind: "image", src }, watermark);
    } else if (fileType === "text" && content !== null) {
      await printFile(name, { kind: "text", text: content }, watermark);
    } else if (fileType === "markdown" && markdownRef.current) {
      await printFile(name, { kind: "markdown", html: markdownRef.current.innerHTML }, watermark);
    } else if (fileType === "html" && htmlBody !== null) {
      await printFile(name, { kind: "html", html: htmlBody, blockRemote }, watermark);
    }
  };

  const loaded = !loading && !error;
  // Download is offered once: here in the note, else in the header.
  const noPreview = loaded && fileType === "unsupported";
  const showNoPreview = () => {
    setResolvedFileType("unsupported");
    setObjectUrl(null);
    setNewTabBlob(null);
    setImageBlob(null);
  };
  const showsPdf = loaded && fileType === "pdf" && !!pdfBlob;
  const pdfReady = showsPdf && pdfState.status === "ready";
  // A PDF that waits for its password prints as an empty page.
  const print = !loaded || (showsPdf && pdfState.status === "password") ? null
    : objectUrl && canPrintPdf ? () => { void printPdfUrl(objectUrl, undefined, pdfBlob); }
    : canPrintFile ? () => { void printPreviewed(); }
    : null;
  printRef.current = print;
  // An installed app hands the new window to the system browser, which
  // cannot load our blob: URL (#865): no dead button there.
  const openInNewTab = objectUrl && newTabBlob && isInlineSafeBlob(newTabBlob) && newTabAllowed && canOpenUrlInNewWindow(objectUrl)
    ? () => { window.open(objectUrl, "_blank", "noopener,noreferrer"); }
    : null;
  const menuActions: PreviewAction[] = [
    ...(pdfReady ? [{ id: "fit-width", label: t("fit_width"), icon: FitWidth, onClick: () => pdf.fitWidth() }] : []),
    ...(print ? [{ id: "print", label: tCommon("print"), icon: Printer, onClick: print, testId: "preview-print" }] : []),
    ...(openInNewTab ? [{ id: "new-tab", label: t("open_in_new_tab"), icon: ExternalLink, onClick: openInNewTab }] : []),
  ];
  const viewActions: PreviewAction[] = pdfReady ? [
    { id: "zoom-out", label: t("zoom_out"), icon: ZoomOut, onClick: () => pdf.zoom(-1) },
    { id: "zoom-in", label: t("zoom_in"), icon: ZoomIn, onClick: () => pdf.zoom(1) },
    { id: "search", label: tCommon("search"), icon: Search, onClick: () => pdf.openSearch(), apart: true },
  ] : [];
  const inPane = layer === "pane" || layer === "area";
  // In a tab the file has the whole of it; over the page it is a sheet on the dimmed page.
  const sheet = inPane ? "h-full w-full overflow-auto bg-background p-6" : "max-h-full w-full max-w-4xl overflow-auto rounded-lg bg-background p-6";
  const note = inPane ? "w-full max-w-lg p-8" : "w-full max-w-lg rounded-lg bg-background p-8";

  return (
    <PreviewShell
      name={emlSubject ?? name}
      onClose={onClose}
      onDownload={downloadsOff || noPreview ? undefined : download}
      neighbours={neighbours}
      source={source}
      layer={layer}
      nested={nested}
      onKey={onKey}
      tools={(extraAction || pdfReady) ? (
        <>
          {extraAction && (
            <Button size="sm" variant="outline" className="me-1 shrink-0" data-testid="preview-extra-action" onClick={extraAction.onClick}>
              {extraAction.label}
            </Button>
          )}
          {pdfReady && <PdfPageField pdf={pdf} />}
        </>
      ) : undefined}
      viewActions={viewActions}
      menuActions={menuActions}
      search={pdfReady && pdfState.searchOpen ? <PdfSearch pdf={pdf} /> : undefined}
    >
      <div
        className={cn(
          "relative flex-1 min-h-0 flex items-center justify-center overflow-auto",
          !inPane && !showsPdf && "p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pl-[calc(1rem+env(safe-area-inset-left))] pr-[calc(1rem+env(safe-area-inset-right))]",
        )}
        // The preview follows its account's "No downloads" (DevicePolicyHost); without one, the strictest.
        {...(policyAccount !== undefined ? { [DEVICE_ACCOUNT_ATTR]: (typeof policyAccount === "object" && policyAccount !== null ? deviceSubjectOf(policyAccount) : policyAccount) ?? "" } : {})}
      >
        {loading && <Spinner label={t("loading")} className={cn("w-8 h-8", inPane ? "text-muted-foreground" : "text-white/80")} />}

        {error && (
          <p className="text-sm text-destructive">{t("preview_error")}</p>
        )}

        {!loading && !error && (fileType === "text") && content !== null && (
          <pre
            className={cn(sheet, "text-sm font-mono whitespace-pre-wrap break-words")}
            onClick={(e) => e.stopPropagation()}
          >
            {content}
          </pre>
        )}

        {noPreview && (
          <div className={cn(note, "text-center")} onClick={(e) => e.stopPropagation()}>
            <p className="text-sm font-medium break-all" dir="auto">{name}</p>
            <p className="mt-3 text-sm text-muted-foreground">{tUx("no_preview")}</p>
            {!downloadsOff && (
              <Button size="sm" className="mt-4 gap-1.5" onClick={download}>
                <Download className="w-4 h-4" />
                {t("download")}
              </Button>
            )}
          </div>
        )}

        {!loading && !error && fileType === "markdown" && content !== null && (
          <div
            className={cn(sheet, "text-sm")}
            onClick={(e) => e.stopPropagation()}
          >
            <SimpleMarkdown content={content} containerRef={markdownRef} />
          </div>
        )}

        {!loading && !error && fileType === "eml" && emlContent && (
          <EmlPreview message={emlContent} onOpenAttachment={openEmlAttachment} linksOff={linksOff} downloadsOff={downloadsOff} printOff={devices.noPrint} fill={inPane} />
        )}

        {!loading && !error && fileType === "image" && objectUrl && (
          <div className="absolute inset-0" {...noMediaSavingProps(downloadsOff)}>
            <ZoomableImage src={objectUrl} alt={name} onBackgroundClick={closeFromBackdrop} onBroken={showNoPreview} />
          </div>
        )}

        {!loading && !error && fileType === "html" && htmlBody !== null && (
          <iframe
            srcDoc={attachmentFrameDocument(restrictMediaControls(htmlBody, downloadsOff), blockRemote, { noPrint: devices.noPrint, noDownloads: downloadsOff })}
            sandbox=""
            className={cn("h-full w-full bg-white", !inPane && "max-w-5xl rounded-lg")}
            title={name}
            onClick={(e) => e.stopPropagation()}
          />
        )}

        {showsPdf && (
          <PdfView
            pdf={pdf}
            blob={pdfBlob}
            name={name}
            linksOff={linksOff}
            subject={policyAccount}
            downloadsOff={downloadsOff}
            instead={[
              ...(downloadsOff ? [] : [{ label: t("download"), onClick: download }]),
              ...(openInNewTab ? [{ label: t("open_in_new_tab"), onClick: openInNewTab }] : []),
            ]}
          />
        )}

        {!loading && !error && fileType === "audio" && objectUrl && (
          <div className={note} onClick={(e) => e.stopPropagation()}>
            {!inPane && <p className="text-sm font-medium mb-4 text-center">{name}</p>}
            <audio controls className="w-full" src={objectUrl} {...mediaControls} />
          </div>
        )}

        {!loading && !error && fileType === "video" && objectUrl && (
          <video
            controls
            {...mediaControls}
            disablePictureInPicture={downloadsOff || undefined}
            className={cn("max-h-full", inPane ? "h-full w-full bg-black" : "max-w-4xl rounded-lg")}
            src={objectUrl}
            onClick={(e) => e.stopPropagation()}
          />
        )}
        {loaded && <Watermark text={watermark} />}
      </div>
      <FilePreviewPluginSection file={file} />
    </PreviewShell>
  );
}
