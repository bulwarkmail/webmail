import { create } from "zustand";
import { Toast, ToastAction } from "@/components/ui/toast";
import { generateUUID } from "@/lib/uuid";
import { toastHooks } from "@/lib/plugin-hooks";
import { recordNotification } from "@/stores/notification-center-store";
import { announce } from "@/lib/announce";
import { effectiveToastDuration } from "@/lib/toast-duration";

/**
 * What a screen reader hears when a toast appears: its title and message as
 * one sentence. The toast container is not a live region itself (its buttons
 * would be read too, and errors need the assertive region).
 */
export function toastAnnouncement(toast: Pick<Toast, "title" | "message" | "srHint">): string {
  const sentence = (a: string, b: string | undefined) => {
    const next = b?.trim();
    if (!next) return a;
    if (!a) return next;
    return /[.!?…:]$/.test(a) ? `${a} ${next}` : `${a}. ${next}`;
  };
  return sentence(sentence(toast.title.trim(), toast.message), toast.srHint);
}

function replacedBy(next: Omit<Toast, "id">, shown: Toast): boolean {
  if (next.group !== undefined) return shown.group === next.group;
  const plain = (t: Omit<Toast, "id">) =>
    t.group === undefined && t.progress === undefined && t.content === undefined && !t.onClick &&
    !t.action && !t.secondaryAction && !t.tertiaryAction && !t.extraActions?.length;
  return plain(next) && plain(shown) && shown.pluginId === next.pluginId &&
    shown.type === next.type && shown.title === next.title && (shown.message ?? "") === (next.message ?? "");
}

/** Whether the app is laid out for a phone now (Tailwind's `sm` breakpoint). */
function onPhone(): boolean {
  try {
    return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(width < 40rem)").matches;
  } catch {
    return false;
  }
}

/**
 * Whether an unprompted plugin toast has to wait: while another one is up,
 * and on a phone while any toast is up, so it never piles onto the others.
 */
function mustWait(next: Pick<Toast, "unprompted" | "pluginId">, shown: Toast[]): boolean {
  if (!next.unprompted || !next.pluginId) return false;
  if (shown.some((t) => t.unprompted)) return true;
  return onPhone() && shown.length > 0;
}

interface ToastStore {
  toasts: Toast[];
  /** Unprompted plugin toasts waiting for their turn, oldest first. */
  waiting: Toast[];
  addToast: (toast: Omit<Toast, "id">) => string;
  /** Change a shown toast in place, e.g. to move a progress toast along. */
  updateToast: (id: string, patch: Partial<Omit<Toast, "id">>) => void;
  removeToast: (id: string) => void;
  clearToasts: () => void;
}

export const useToastStore = create<ToastStore>((set, get) => ({
  toasts: [],
  waiting: [],

  addToast: (toast) => {
    // FTM fix (2026-08-22): crypto.randomUUID() only exists in SECURE contexts
    // (https/localhost). On a plain-http LAN origin it is undefined, so EVERY
    // toast crashed -- and took the caller's post-success path down with it
    // (calendar save: the success toast threw before the dialog-close ran).
    const id = generateUUID();
    const newToast: Toast = {
      ...toast,
      id,
      // The "Notification duration" setting, for toasts with an action
      // and errors (lib/toast-duration).
      duration: effectiveToastDuration(toast),
    };

    const replaced = get().toasts.filter((t) => replacedBy(toast, t));
    const stays = get().toasts.filter((t) => !replaced.includes(t));
    if (mustWait(newToast, stays)) {
      // Its turn comes when the toasts up now have gone (removeToast); the
      // bell's list has an error or warning at once.
      set((state) => ({ waiting: [...state.waiting.filter((t) => !replacedBy(toast, t)), newToast] }));
      if (toast.type === "error" || toast.type === "warning") recordToastNotification(toast);
      return id;
    }
    set((state) => ({
      toasts: [...state.toasts.filter((t) => !replaced.includes(t)), newToast],
    }));
    for (const old of replaced) void toastHooks.onToastDismiss.emit({ id: old.id });
    showing(newToast);
    if (toast.type === "error" || toast.type === "warning") recordToastNotification(toast);
    return id;
  },

  updateToast: (id, patch) => {
    set((state) => ({
      toasts: state.toasts.map((t) => (t.id === id ? { ...t, ...patch } : t)),
      waiting: state.waiting.map((t) => (t.id === id ? { ...t, ...patch } : t)),
    }));
  },

  removeToast: (id) => {
    if (get().waiting.some((t) => t.id === id)) {
      set((state) => ({ waiting: state.waiting.filter((t) => t.id !== id) }));
      return;
    }
    const gone = get().toasts.find((t) => t.id === id);
    if (!gone) return;
    set((state) => ({
      toasts: state.toasts.filter((toast) => toast.id !== id),
    }));
    if (gone.content === undefined) void toastHooks.onToastDismiss.emit({ id });
    // The next unprompted toast, when nothing holds it back any more.
    const [next, ...rest] = get().waiting;
    if (next && !mustWait(next, get().toasts)) {
      set((state) => ({ toasts: [...state.toasts, next], waiting: rest }));
      showing(next);
    }
  },

  clearToasts: () => {
    set({ toasts: [], waiting: [] });
  },
}));

/** A toast has come up: read it out and tell the plugins that listen. */
function showing(newToast: Toast): void {
  announce(toastAnnouncement(newToast), { assertive: newToast.type === "error" });
  // A plugin's notice (a toast with a body of its own) is that plugin's
  // business: other plugins hear neither its title nor that it went.
  if (newToast.content === undefined) {
    void toastHooks.onToastShow.emit({
      id: newToast.id, type: newToast.type, title: newToast.title, message: newToast.message ?? "",
    });
  }
}

/** Errors and warnings stay in the bell's list after the toast is gone, with the plugin that asked for one. */
function recordToastNotification(toast: Omit<Toast, "id">): void {
  if (toast.type !== "error" && toast.type !== "warning") return;
  recordNotification({
    level: toast.type, title: toast.title, body: toast.message ?? "",
    ...(toast.path ? { path: toast.path } : {}),
    ...(toast.pluginId ? { pluginId: toast.pluginId, pluginName: toast.pluginName ?? toast.pluginId } : {}),
  });
}

interface ToastOptions {
  message?: string;
  action?: ToastAction;
  secondaryAction?: ToastAction;
  tertiaryAction?: ToastAction;
  duration?: number;
  pauseOnHover?: boolean;
  srHint?: string;
  /** A plugin's toast: see Toast.pluginId. */
  pluginId?: string;
  pluginName?: string;
  /** See Toast.unprompted. */
  unprompted?: boolean;
  path?: string;
  group?: string;
  behind?: Toast["behind"];
  cardId?: string;
  revision?: number;
  onLeave?: () => void;
}

function showToast(type: Toast["type"], title: string, options?: string | ToastOptions, defaultDuration?: number): string {
  const opts = typeof options === "string" ? { message: options } : options;
  return useToastStore.getState().addToast({
    type,
    title,
    message: opts?.message,
    action: opts?.action,
    secondaryAction: opts?.secondaryAction,
    tertiaryAction: opts?.tertiaryAction,
    duration: opts?.duration ?? defaultDuration,
    pauseOnHover: opts?.pauseOnHover,
    srHint: opts?.srHint,
    ...(opts?.pluginId ? { pluginId: opts.pluginId, pluginName: opts.pluginName, ...(opts.unprompted ? { unprompted: true } : {}) } : {}),
    ...(opts?.path ? { path: opts.path } : {}),
    group: opts?.group,
    behind: opts?.behind,
    cardId: opts?.cardId,
    revision: opts?.revision,
    onLeave: opts?.onLeave,
  });
}

interface ProgressToastOptions {
  message?: string;
  /** 0..1, or null while unknown. */
  progress: number | null;
  action?: ToastAction;
}

export const toast = {
  /**
   * A toast for work in progress. It stays until updated or dismissed; move
   * it along with `toast.update(id, { progress, message })`.
   */
  progress: (title: string, options: ProgressToastOptions): string =>
    useToastStore.getState().addToast({ type: "info", title, duration: 0, ...options }),
  update: (id: string, patch: Partial<Omit<Toast, "id">>) => useToastStore.getState().updateToast(id, patch),
  dismiss: (id: string) => useToastStore.getState().removeToast(id),
  success: (title: string, options?: string | ToastOptions) => showToast("success", title, options),
  error: (title: string, options?: string | ToastOptions) => showToast("error", title, options, 10000),
  info: (title: string, options?: string | ToastOptions) => showToast("info", title, options),
  warning: (title: string, options?: string | ToastOptions) => showToast("warning", title, options),
};
