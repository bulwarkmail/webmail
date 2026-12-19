import { useCallback } from "react";
import { usePromiseDialog } from "@/hooks/use-promise-dialog";
import { isFullCatalogReady, waitForFullCatalog } from "@/i18n/catalog-ready";

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  variant?: "default" | "destructive";
}

export type ConfirmInput = ConfirmOptions | (() => ConfirmOptions);

function hasMissingText(options: ConfirmOptions): boolean {
  return !options.title.trim()
    || !options.message.trim()
    || (options.confirmText !== undefined && !options.confirmText.trim())
    || (options.cancelText !== undefined && !options.cancelText.trim());
}

export function useConfirmDialog() {
  const { request, open, answer, close } = usePromiseDialog<ConfirmOptions, boolean>(false);
  const onConfirm = useCallback(() => answer(true), [answer]);

  const confirm = useCallback(async (input: ConfirmInput): Promise<boolean> => {
    if (typeof input === "function") {
      if (!isFullCatalogReady()) {
        const first = input();
        if (!hasMissingText(first)) return open(first);
        await waitForFullCatalog();
        return open(input());
      }
      return open(input());
    }
    if (!isFullCatalogReady() && hasMissingText(input)) {
      await waitForFullCatalog();
    }
    return open(input);
  }, [open]);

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
    confirm,
  };
}
