"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Folder } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { useConflictAnswer } from "@/components/files/use-conflict-answer";
import type { ConflictAnswer, UploadConflict, UploadConflictChoice } from "@/lib/files-upload-conflicts";
import { useIsTabInFront } from "@/hooks/use-pane-context";
import { useAccountStore } from "@/stores/account-store";
import { useFileStore } from "@/stores/file-store";

export interface UploadConflictQuestion {
  conflict: UploadConflict;
  /** How many conflicts are left, this one included. */
  remaining: number;
  answer: (answer: ConflictAnswer) => void;
  /** What the question before this one was answered with, in the same upload. */
  after?: UploadConflictChoice;
  /** Where the upload was started: the login and the folder on screen, whose list asks (UploadConflictLine). */
  login: string | null;
  folderId: string | null;
  /** The folder in that list the files go into, when it isn't the open one. */
  into?: string;
  /** The folder the files go into, from the top: the dialog asks where that folder isn't on screen. */
  folderPath: string;
  /** Whether a list shows the question. */
  placed: { current: boolean };
}

/** Asks in the dialog while no file list shows the question: another folder was opened, a tab of its own is in front. */
export function UploadConflictFallback({ question }: { question: UploadConflictQuestion | null }) {
  const currentParentId = useFileStore((s) => s.currentParentId);
  const login = useFileStore((s) => s.currentAccountId);
  // Behind another tab the list is still there, and nobody sees it ask.
  const inFront = useIsTabInFront();
  const [unplaced, setUnplaced] = useState<UploadConflictQuestion | null>(null);
  useEffect(() => {
    if (!question) {
      setUnplaced(null);
      return;
    }
    const frame = requestAnimationFrame(() => setUnplaced(question.placed.current && inFront ? null : question));
    return () => cancelAnimationFrame(frame);
  }, [question, currentParentId, login, inFront]);
  return <UploadConflictDialog question={unplaced === question ? question : null} />;
}

/**
 * "<name> already exists." Replace, Keep both or Skip, and with more than
 * one conflict left, "Do this for all n conflicts" (pim-10). Closing it
 * (Escape, Cancel) calls off the whole upload.
 */
export function UploadConflictDialog({ question }: { question: UploadConflictQuestion | null }) {
  const t = useTranslations("ux_pim_files");
  const tConfirm = useTranslations("confirm_dialog");
  const [applyToAll, setApplyToAll] = useState(false);
  const checkboxId = useId();
  const skipRef = useRef<HTMLButtonElement>(null);
  // The account only where another one is on screen by now.
  const loginOnScreen = useFileStore((s) => s.currentAccountId);
  const elsewhere = question && question.login !== loginOnScreen ? question.login : null;
  const accountName = useAccountStore((s) => {
    const account = elsewhere ? s.accounts.find((a) => a.id === elsewhere) : undefined;
    return account?.label || account?.email;
  });
  // Each question starts unticked.
  useEffect(() => setApplyToAll(false), [question]);
  const choose = useConflictAnswer(question, applyToAll);
  if (!question) return null;
  const { conflict, folderPath, remaining, answer } = question;
  return (
    <Dialog
      isOpen
      onClose={() => answer(null)}
      role="alertdialog"
      title={t("conflict_title", { name: conflict.name })}
      description={
        <>
          <span className="mb-2 flex items-start gap-1.5 text-foreground">
            <Folder className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 wrap-anywhere">{accountName ? `${accountName} / ${folderPath}` : folderPath}</span>
          </span>
          {" "}
          {conflict.kind === "folder" ? t("conflict_folder_hint") : t("conflict_file_hint")}
        </>
      }
      showClose={false}
      initialFocus={skipRef}
      testId="upload-conflict-dialog"
      footer={
        <>
          <Button variant="ghost" onClick={choose(null)} className="sm:me-auto">{tConfirm("cancel")}</Button>
          <Button ref={skipRef} variant="outline" onClick={choose("skip")}>{t("skip")}</Button>
          <Button variant="outline" onClick={choose("replace")}>{t("replace")}</Button>
          <Button onClick={choose("keep")}>{t("keep_both")}</Button>
        </>
      }
    >
      {remaining > 1 && (
        <label htmlFor={checkboxId} className="flex items-center gap-2 text-sm">
          <input
            id={checkboxId}
            type="checkbox"
            checked={applyToAll}
            onChange={(e) => setApplyToAll(e.target.checked)}
            className="h-4 w-4"
          />
          {t("apply_to_all", { count: remaining })}
        </label>
      )}
    </Dialog>
  );
}
