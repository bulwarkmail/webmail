import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { usePromiseDialog } from "@/hooks/use-promise-dialog";
import { useStableHandlers } from "@/hooks/use-stable-handlers";
import { isFullCatalogReady, waitForFullCatalog } from "@/i18n/catalog-ready";
import { toast } from "@/stores/toast-store";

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

/**
 * Whether a question can be shown. The texts it needs can fail to load (no connection, or files
 * of a version the server no longer has): a question that deletes is not asked without its words
 * then, and a notice says what helps. `readEarly`: its texts were read before the rest of them
 * came, and stay empty.
 */
export function useCanAsk(): (options: ConfirmOptions, readEarly?: boolean) => boolean {
  const t = useTranslations("confirm_dialog");
  // The same function on every render: the rows of the mail list get it through `confirm`.
  const { canAsk } = useStableHandlers({
    canAsk: (options: ConfirmOptions, readEarly = false): boolean => {
      if (options.variant !== "destructive" || (isFullCatalogReady() && !readEarly) || !hasMissingText(options)) return true;
      toast.error(t("not_loaded"));
      return false;
    },
  });
  return canAsk;
}

export function useConfirmDialog() {
  const canAsk = useCanAsk();
  const { request, open, answer, close } = usePromiseDialog<ConfirmOptions, boolean>(false);
  const onConfirm = useCallback(() => answer(true), [answer]);

  const confirm = useCallback(async (input: ConfirmInput): Promise<boolean> => {
    if (typeof input === "function") {
      if (!isFullCatalogReady()) {
        const first = input();
        if (!hasMissingText(first)) return open(first);
        await waitForFullCatalog();
        const question = input();
        return canAsk(question) && open(question);
      }
      return open(input());
    }
    const readEarly = !isFullCatalogReady();
    if (readEarly && hasMissingText(input)) await waitForFullCatalog();
    return canAsk(input, readEarly) && open(input);
  }, [open, canAsk]);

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
