"use client";

import { useState, useRef, useCallback, useEffect, useLayoutEffect } from "react";
import { useTranslations } from "next-intl";
import { isAppLockedNow } from "@/lib/app-lock/state";
import { getDesktopBridge } from "@/lib/desktop/bridge";
import { useCloseOnBack } from "@/hooks/use-close-on-back";
import { useAuthStore } from "@/stores/auth-store";
import { toast } from "@/stores/toast-store";
import { returnToContacts, type ContactsDraft } from "./contacts-return";
import type { ContactsShell } from "./use-contacts-shell";

const FORM_VIEWS = ["create", "edit", "group-create", "group-edit"];

/** Where a closed form leaves the pane. */
function viewBehind(draft: ContactsDraft) {
  if (draft.kind === "contact") return draft.contactId ? "detail" as const : "list" as const;
  return draft.groupId ? "group-detail" as const : "list" as const;
}

/** Keeps what a contact or group form holds: any way out of it closes it at once, with an Undo. */
export function useContactsEditorGuard(shell: ContactsShell) {
  const { isEmbedded, router, setNarrowSidebarOpen, setView, t, view } = shell;
  const tCalendar = useTranslations("calendar");
  const [editorDirty, setEditorDirty] = useState(false);
  const draftRef = useRef<ContactsDraft | null>(null);
  // The login the form was filled in under: the active one may have changed by the time it closes.
  const loginRef = useRef<string | null>(null);
  const discardedRef = useRef<{ form: ContactsDraft["form"]; toastId: string } | null>(null);
  // Tells one form from the next where the same kind of form follows on the last.
  const [formKey, setFormKey] = useState(0);
  const [restored, setRestored] = useState<ContactsDraft | null>(null);

  const keepDraft = useCallback((draft: ContactsDraft | null) => {
    // As the first change is made, not on every later one: the form hands its draft over
    // again while the account is being switched, and would then count as the next one's.
    if (draft && !draftRef.current) loginRef.current = useAuthStore.getState().activeAccountId;
    draftRef.current = draft;
    setEditorDirty(!!draft);
  }, []);
  useEffect(() => {
    if (FORM_VIEWS.includes(view)) return;
    keepDraft(null);
    setRestored(null);
  }, [view, keepDraft]);

  /** Closes the form that is open. With unsaved input it says so, and Undo opens it again as it was. */
  const discard = useCallback(() => {
    setRestored(null);
    const draft = draftRef.current;
    if (!draft) return;
    keepDraft(null);
    setFormKey((key) => key + 1);
    setView(viewBehind(draft));
    // Signed out: nobody is left to go back to it.
    if (!useAuthStore.getState().isAuthenticated) return;
    const login = isEmbedded ? null : loginRef.current;
    const offerUndo = () => {
      const toastId = toast.success(tCalendar("discard.done"), {
        group: "contacts-discarded",
        // Its login couldn't be reached just now: the input isn't given up for that.
        action: { label: t("undo"), onClick: () => returnToContacts({ login, draft }, offerUndo) },
      });
      discardedRef.current = { form: draft.form, toastId };
    };
    offerUndo();
  }, [isEmbedded, keepDraft, setView, t, tCalendar]);

  /** Opens a discarded form again; the caller sets the view it is in. */
  const restoreDraft = useCallback((draft: ContactsDraft) => {
    discard();
    setFormKey((key) => key + 1);
    setRestored(draft);
  }, [discard]);

  /**
   * Around a save: `saveStarted()` before it, and what it returns after it. False when the
   * form was left meanwhile: it is saved now, so its Undo goes, and the page stays where
   * the user went.
   */
  const saveStarted = useCallback(() => {
    const form = draftRef.current?.form;
    return (): boolean => {
      if (draftRef.current?.form === form) {
        keepDraft(null);
        return true;
      }
      const discarded = discardedRef.current;
      if (discarded && discarded.form === form) toast.dismiss(discarded.toastId);
      return false;
    };
  }, [keepDraft]);

  const guard = <A extends unknown[]>(action: (...args: A) => unknown) => (...args: A): void => {
    discard();
    action(...args);
  };

  // Another page takes the form off the screen. In a layout effect: the toast is up
  // before the page that follows is drawn.
  const discardRef = useRef(discard);
  useLayoutEffect(() => {
    discardRef.current = discard;
  });
  useLayoutEffect(() => () => { discardRef.current(); }, []);
  // A reload, or a page outside the app, can't be undone: the browser asks.
  useEffect(() => {
    if (!editorDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      // The app lock asks nobody: the page is going to the lock screen. Nor does the
      // desktop app, where a stopped unload is a window that doesn't close.
      if (!isAppLockedNow() && !getDesktopBridge()?.lifecycle) e.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [editorDirty]);
  const handleCancelRef = useRef<() => void>(() => {});
  // Set when the app itself goes Back (to the email it came from): the
  // guard's history entry is in the way then, and is stepped over.
  const leavingRef = useRef(false);
  useEffect(() => { if (editorDirty) leavingRef.current = false; }, [editorDirty]);
  const backGuard = useCloseOnBack({ active: editorDirty, onBack: () => {
    if (leavingRef.current) {
      leavingRef.current = false;
      window.history.back();
      return;
    }
    discard();
    handleCancelRef.current();
  } });
  const routerBack = useCallback(() => {
    if (backGuard.armed()) leavingRef.current = true;
    router.back();
  }, [backGuard, router]);
  // Anything picked in the drawer closes it (R7).
  const fromDrawer = <A extends unknown[], R>(action: (...args: A) => R) => (...args: A): R => {
    setNarrowSidebarOpen(false);
    return action(...args);
  };

  return { draftRef, keepDraft, discard, restored, restoreDraft, formKey, saveStarted, guard, handleCancelRef, routerBack, fromDrawer };
}

export type ContactsEditorGuard = ReturnType<typeof useContactsEditorGuard>;
