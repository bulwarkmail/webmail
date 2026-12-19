"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { useTranslations } from "next-intl";
import { PromptDialog } from "@/components/ui/prompt-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AnchoredPopover, useIsPhoneViewport, type PopoverAnchorRect } from "@/components/ui/anchored-popover";
import { splitAttachmentName } from "@/lib/attachment-name";
import { plainFileNameProblem } from "@/lib/file-name-rules";

interface RenameAttachmentDialogProps {
  isOpen: boolean;
  /** The name as it is now; its extension stays as it is. */
  name: string;
  onClose: () => void;
  /** Called with the new name, extension included; not when it is unchanged. */
  onRename: (name: string) => void;
  /** When set (desktop), renders as a compact inline rename popover anchored to the chip. */
  anchorRect?: PopoverAnchorRect | null;
  anchorRef?: RefObject<HTMLElement | null>;
}

/**
 * Renames an attachment in the composer or the reader. Only the part before
 * the extension can be edited, so the file keeps its type.
 */
export function RenameAttachmentDialog({
  isOpen,
  name,
  onClose,
  onRename,
  anchorRect,
  anchorRef,
}: RenameAttachmentDialogProps) {
  const t = useTranslations("attachment_rename");
  const isMobile = useIsPhoneViewport();
  const [stem, ext] = splitAttachmentName(name);
  const [value, setValue] = useState(stem);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setValue(stem);
    setError(null);
    if (anchorRect && !isMobile) {
      requestAnimationFrame(() => {
        inputRef.current?.focus({ preventScroll: true });
        inputRef.current?.select();
      });
    }
  }, [isOpen, stem, anchorRect, isMobile]);

  const validate = (candidate: string): string | null => {
    const problem = plainFileNameProblem(candidate);
    if (!problem) return null;
    return problem.kind === "tooLong" ? t("rename_too_long") : t("rename_invalid_chars");
  };

  if (isOpen && anchorRect && !isMobile) {
    return (
      <AnchoredPopover
        anchorRect={anchorRect}
        anchorRef={anchorRef}
        onClose={onClose}
        label={t("rename_title")}
        testId="rename-attachment-popover"
        width={292}
        align="start"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = value.trim();
            const problem = validate(trimmed);
            if (problem) {
              setError(problem);
              return;
            }
            const next = trimmed + ext;
            if (next !== name) onRename(next);
            onClose();
          }}
          className="p-2.5 space-y-2"
        >
          <div className="text-[0.6875rem] font-semibold uppercase tracking-wider text-muted-foreground">
            {t("rename_title")}
          </div>
          <div className="flex items-center gap-1.5">
            <Input
              ref={inputRef}
              type="text"
              value={value}
              aria-label={t("rename_title")}
              aria-invalid={!!error}
              onChange={(e) => {
                setValue(e.target.value);
                setError(null);
              }}
              className="h-8 flex-1 text-sm"
            />
            {ext && <span className="shrink-0 text-xs text-muted-foreground">{ext}</span>}
            <Button type="submit" size="xs" disabled={!value.trim()}>
              {t("rename")}
            </Button>
          </div>
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        </form>
      </AnchoredPopover>
    );
  }

  return (
    <PromptDialog
      isOpen={isOpen}
      onClose={onClose}
      title={t("rename_title")}
      defaultValue={stem}
      suffix={ext}
      confirmText={t("rename")}
      validate={validate}
      onSubmit={(nextStem) => {
        const next = nextStem + ext;
        if (next !== name) onRename(next);
      }}
    />
  );
}
