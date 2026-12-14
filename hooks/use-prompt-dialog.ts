import { usePromiseDialog } from "@/hooks/use-promise-dialog";

interface PromptOptions {
  title: string;
  message?: string;
  placeholder?: string;
  defaultValue?: string;
  confirmText?: string;
  cancelText?: string;
}

export function usePromptDialog() {
  const { request, open, answer, close } = usePromiseDialog<PromptOptions, string | null>(null);

  return {
    dialogProps: {
      isOpen: request !== null,
      onClose: close,
      onSubmit: answer,
      title: request?.title ?? "",
      message: request?.message,
      placeholder: request?.placeholder,
      defaultValue: request?.defaultValue ?? "",
      confirmText: request?.confirmText,
      cancelText: request?.cancelText,
    },
    prompt: open,
  };
}
