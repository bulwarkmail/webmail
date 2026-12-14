import { useCallback } from "react";
import { usePromiseDialog } from "@/hooks/use-promise-dialog";

interface ConfirmOptions {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  variant?: "default" | "destructive";
}

export function useConfirmDialog() {
  const { request, open, answer, close } = usePromiseDialog<ConfirmOptions, boolean>(false);
  const onConfirm = useCallback(() => answer(true), [answer]);

  return {
    dialogProps: {
      isOpen: request !== null,
      onClose: close,
      onConfirm,
      title: request?.title ?? "",
      message: request?.message ?? "",
      confirmText: request?.confirmText,
      cancelText: request?.cancelText,
      variant: request?.variant || "default",
    },
    confirm: open,
  };
}
