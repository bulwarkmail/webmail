import { toast } from '@/stores/toast-store';

/**
 * Puts text on the clipboard and says how it went in a toast. The Clipboard
 * API is missing on insecure origins and can be refused by permission
 * policy: a copy that silently did nothing reads as a broken button. True
 * when it was copied.
 */
export async function copyWithToast(text: string, messages: { copied: string; failed: string }): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    toast.error(messages.failed);
    return false;
  }
  toast.success(messages.copied);
  return true;
}
