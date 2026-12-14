"use client";

import { useEffect, useCallback, useRef } from "react";
import { useTranslations } from "next-intl";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";

export function useEditorDiscard(isDirty: boolean, onClose: () => void, onDirtyChange?: (dirty: boolean) => void) {
  const t = useTranslations("calendar");
  useEffect(() => { onDirtyChange?.(isDirty); }, [isDirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  const { dialogProps: discardDialogProps, confirm: confirmDiscard } = useConfirmDialog();
  const askingRef = useRef(false);
  // Runs `then` at once when nothing would be lost, else after "Discard".
  const whenDiscarded = useCallback((then: () => void) => {
    if (!isDirty) { then(); return; }
    if (askingRef.current) return;
    askingRef.current = true;
    void confirmDiscard({
      title: t("discard.title"),
      message: t("discard.message"),
      confirmText: t("discard.confirm"),
      cancelText: t("discard.keep"),
      variant: "destructive",
    }).then((ok) => {
      askingRef.current = false;
      if (ok) then();
    });
  }, [isDirty, confirmDiscard, t]);
  const requestClose = useCallback(() => whenDiscarded(onClose), [whenDiscarded, onClose]);
  return { askingRef, requestClose, whenDiscarded, discardDialogProps };
}
