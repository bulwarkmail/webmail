import { ToastContainer } from '@/components/ui/toast';
import { useToastStore } from '@/stores/toast-store';

/** The toasts of the store, drawn as the app draws them. */
export function Toasts() {
  const toasts = useToastStore((s) => s.toasts);
  const removeToast = useToastStore((s) => s.removeToast);
  return <ToastContainer toasts={toasts} onClose={removeToast} />;
}
