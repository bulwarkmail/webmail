"use client";

import "./pdf-view.css";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, ChevronUp } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { ToolbarSearch } from "@/components/ui/toolbar";
import type { PdfController, PdfState } from "@/components/files/pdf-controller";
import { saveBlobAs, type DownloadSubject } from "@/lib/download-guard";

export function usePdfState(pdf: PdfController): PdfState {
  return useSyncExternalStore(pdf.subscribe, pdf.get, pdf.get);
}

interface PdfViewProps {
  pdf: PdfController;
  blob: Blob;
  name: string;
  linksOff?: boolean;
  /** Whose files these are, for what a device policy allows. */
  subject?: DownloadSubject;
  downloadsOff: boolean;
  /** What a PDF that can't be shown offers instead. */
  instead: { label: string; onClick: () => void }[];
}

function PasswordForm({ wrong, onSubmit }: { wrong: boolean; onSubmit: (password: string) => void }) {
  const t = useTranslations();
  const [password, setPassword] = useState("");
  return (
    <form
      className="flex w-full max-w-xs flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (password) onSubmit(password);
      }}
    >
      <div className="flex gap-2">
        <Input
          type="password"
          autoFocus
          // "off" is ignored for a password, and the browser would offer the mail account's.
          autoComplete="one-time-code"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={t("login.password_label")}
          aria-label={t("login.password_label")}
          aria-invalid={wrong || undefined}
        />
        <Button type="submit" disabled={!password}>{t("files.open")}</Button>
      </div>
      {wrong && <p className="text-start text-sm text-destructive">{t("settings.security.link_device.error_wrong_password")}</p>}
    </form>
  );
}

/** The pages of a PDF, from edge to edge. Its bar is the preview's (pdfBar). */
export function PdfView({ pdf, blob, name, linksOff = false, subject, downloadsOff, instead }: PdfViewProps) {
  const t = useTranslations("files");
  const tPage = useTranslations("admin.delegation");
  const containerRef = useRef<HTMLDivElement>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const { status, wrongPassword } = usePdfState(pdf);
  const latest = useRef({ tPage, subject });
  latest.current = { tPage, subject };

  useEffect(() => {
    const container = containerRef.current;
    const pages = pagesRef.current;
    if (!container || !pages) return;
    return pdf.open(container, pages, blob, {
      linksOff,
      pageLabel: (page) => latest.current.tPage("report_page", { page }),
      onSaveAttachment: downloadsOff ? undefined : (data, file) => {
        saveBlobAs(new Blob([data as BlobPart]), file, { kind: "attachment", subject: latest.current.subject });
      },
    });
  }, [pdf, blob, linksOff, downloadsOff]);

  // The keys scroll the pages at once, unless the focus is somewhere the reader put it.
  useEffect(() => {
    if (status !== "ready") return;
    const at = document.activeElement;
    if (!at || at === document.body || at.closest('[role="dialog"], [data-preview-area]')?.contains(containerRef.current)) pdf.focus();
  }, [pdf, status]);

  const failed = status === "password" || status === "broken";
  return (
    <div className="absolute inset-0 bg-muted" onClick={(e) => e.stopPropagation()}>
      <div
        ref={containerRef}
        data-pdf-view=""
        role="document"
        aria-label={name}
        tabIndex={failed ? -1 : 0}
        className="absolute inset-0 overflow-x-auto overflow-y-scroll outline-none pb-[env(safe-area-inset-bottom)]"
        style={{ touchAction: "pan-x pan-y" }}
      >
        <div ref={pagesRef} className="pdfViewer" />
      </div>
      {status === "loading" && (
        <div className="absolute inset-0 flex items-center justify-center">
          <Spinner label={t("loading")} className="h-8 w-8 text-muted-foreground" />
        </div>
      )}
      {failed && (
        <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-4 p-6 text-center">
          <p className="max-w-sm text-sm text-foreground">{t(status === "password" ? "pdf_password" : "pdf_damaged")}</p>
          {status === "password" && <PasswordForm key={String(wrongPassword)} wrong={wrongPassword} onSubmit={(password) => pdf.unlock(password)} />}
          {instead.length > 0 && (
            <div className="flex flex-wrap justify-center gap-2">
              {instead.map(({ label, onClick }, index) => (
                <Button key={label} size="sm" variant={index === 0 && status !== "password" ? "default" : "outline"} onClick={onClick}>{label}</Button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** "3 of 12", the 3 to type in. */
export function PdfPageField({ pdf }: { pdf: PdfController }) {
  const tCount = useTranslations("email_viewer");
  const tPage = useTranslations("plugin_frames");
  const { page, pages } = usePdfState(pdf);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (inputRef.current) inputRef.current.value = String(page);
  }, [page]);
  // The words around the two numbers are the language's own.
  const [before, after] = tCount("mv_position", { index: "\u0000", total: pages }).split("\u0000");
  return (
    <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-sm tabular-nums text-muted-foreground">
      {before}
      <Input
        ref={inputRef}
        defaultValue={page}
        inputMode="numeric"
        autoComplete="off"
        aria-label={tPage("page")}
        className="h-8 px-2 text-center"
        style={{ width: `calc(${Math.max(2, String(pages).length)}ch + 1.125rem)` }}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          pdf.goTo(Math.min(pages, Math.max(1, Number.parseInt(e.currentTarget.value, 10) || page)));
          pdf.focus();
        }}
        onBlur={(e) => { e.currentTarget.value = String(pdf.get().page); }}
      />
      {after}
    </span>
  );
}

/** The search in the document, in the place of the bar's buttons. */
export function PdfSearch({ pdf }: { pdf: PdfController }) {
  const t = useTranslations("common");
  const tKeys = useTranslations("key_sets");
  const tCount = useTranslations("email_viewer");
  const tList = useTranslations("email_list");
  const { found } = usePdfState(pdf);
  const [query, setQuery] = useState("");
  const none = !!found && !found.searching && found.total === 0;
  return (
    <div className="flex min-w-0 flex-[3] items-center gap-1" role="search">
      <ToolbarSearch
        className="min-w-0 max-w-md flex-1"
        aria-label={t("search")}
        placeholder={t("search")}
        autoComplete="off"
        autoFocus
        value={query}
        onChange={(e) => { setQuery(e.target.value); pdf.search(e.target.value); }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            pdf.nextMatch(e.shiftKey);
          }
        }}
        onClear={() => pdf.closeSearch()}
        clearLabel={t("close")}
        alwaysShowClear
      />
      <span role="status" className="shrink-0 whitespace-nowrap px-1 text-sm tabular-nums text-muted-foreground">
        {none ? tList("no_search_results") : found && found.total > 0 ? tCount("mv_position", { index: found.current, total: found.total }) : ""}
      </span>
      <IconButton label={tKeys("find_previous")} disabled={!found?.total} onClick={() => pdf.nextMatch(true)}><ChevronUp /></IconButton>
      <IconButton label={tKeys("find_next")} disabled={!found?.total} onClick={() => pdf.nextMatch()}><ChevronDown /></IconButton>
    </div>
  );
}
