"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useTranslations } from "next-intl";
import { X } from "@/components/icons";
import { ANSWER_GUARD_MS, useSecondClickGuard } from "@/components/ui/ask-in-place";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import type { UploadConflictQuestion } from "@/components/files/upload-conflict-dialog";
import type { ConflictAnswer, UploadConflictChoice } from "@/lib/files-upload-conflicts";
import { cn } from "@/lib/cn";
import { isEditableElement, isShown } from "@/lib/keyboard";

/**
 * "<name> is already here." in one line on top of the file list: Skip, Replace or Keep
 * both, and with more than one conflict left, "Do this for all n conflicts". The cross and
 * Escape call off the whole upload. Where no list shows it, UploadConflictDialog asks.
 */
export function UploadConflictLine({ question, className }: { question: UploadConflictQuestion; className?: string }) {
  const t = useTranslations("ux_pim_files");
  const tConfirm = useTranslations("confirm_dialog");
  const [applyToAll, setApplyToAll] = useState(false);
  const textId = useId();
  const checkboxId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const skipRef = useRef<HTMLButtonElement>(null);
  const shownAt = useRef(0);
  const { conflict, into, remaining, answer, placed } = question;
  useSecondClickGuard(rootRef, question);

  useLayoutEffect(() => {
    placed.current = !!rootRef.current && isShown(rootRef.current);
    return () => { placed.current = false; };
  }, [placed]);

  // Each question starts unticked, with the focus on its first button.
  useEffect(() => {
    setApplyToAll(false);
    shownAt.current = performance.now();
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Someone went on typing (a name, a search) while the upload started.
    if (!before || !isEditableElement(before)) skipRef.current?.focus({ preventScroll: true });
    return () => {
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (active && active !== document.body) return;
        const target = before?.isConnected && before !== document.body ? before : document.querySelector<HTMLElement>('[data-resource][tabindex="0"]');
        target?.focus({ preventScroll: true });
      });
    };
  }, [question]);

  // On the element itself, not through React: a pane around it closes on Escape too.
  const latest = useRef(answer);
  useLayoutEffect(() => { latest.current = answer; });
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      latest.current(null);
    };
    root.addEventListener("keydown", onKeyDown);
    return () => root.removeEventListener("keydown", onKeyDown);
  }, []);

  const give = (value: ConflictAnswer) => (e: MouseEvent) => {
    // The second half of a double click on the question before this one.
    if (e.detail > 0 && performance.now() - shownAt.current < ANSWER_GUARD_MS) return;
    answer(value);
  };
  const choose = (choice: UploadConflictChoice) => give({ choice, applyToAll: applyToAll && remaining > 1 });
  const ignoreRepeat = (e: KeyboardEvent) => {
    if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault();
  };

  return (
    <div
      ref={rootRef}
      role="group"
      aria-labelledby={textId}
      data-inline-question=""
      data-testid="upload-conflict"
      onKeyDown={ignoreRepeat}
      className={cn("flex w-full flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-muted/30 px-4 py-2 text-sm text-foreground max-md:items-start", className)}
    >
      <div className="min-w-[12rem] flex-1 space-y-1.5">
        <p id={textId} className="wrap-anywhere">
          {conflict.kind === "folder"
            ? `${t("conflict_title", { name: conflict.name })} ${t("conflict_folder_hint")}`
            : into ? t("conflict_in", { name: conflict.name, folder: into }) : t("conflict_here", { name: conflict.name })}
        </p>
        {remaining > 1 && (
          <label htmlFor={checkboxId} className="flex w-fit items-center gap-2 pointer-coarse:min-h-11">
            <input id={checkboxId} type="checkbox" checked={applyToAll} onChange={(e) => setApplyToAll(e.target.checked)} className="size-4" />
            {t("apply_to_all", { count: remaining })}
          </label>
        )}
      </div>
      <div className="flex flex-wrap justify-end gap-2 max-md:order-last max-md:w-full">
        <Button ref={skipRef} type="button" variant="outline" size="sm" className="max-md:h-11" aria-describedby={textId} onClick={choose("skip")}>{t("skip")}</Button>
        <Button type="button" variant="outline" size="sm" className="max-md:h-11" aria-describedby={textId} onClick={choose("replace")}>{t("replace")}</Button>
        <Button type="button" size="sm" className="max-md:h-11" aria-describedby={textId} onClick={choose("keep")}>{t("keep_both")}</Button>
      </div>
      <IconButton label={tConfirm("cancel")} className="-me-2 max-md:size-11 max-md:-mt-2 text-muted-foreground" onClick={give(null)}><X /></IconButton>
    </div>
  );
}
