"use client";

import { useState, useRef, useCallback, useEffect } from "react";
import { useLeaveGuard } from "@/lib/leave-guard";
import { isAppLockedNow } from "@/lib/app-lock/state";
import { useCloseOnBack } from "@/hooks/use-close-on-back";
import type { ContactsShell } from "./use-contacts-shell";

/** Asks before a contact form with changes is left, by any way out of it. */
export function useContactsEditorGuard(shell: ContactsShell) {
  const { confirmDialog, router, setNarrowSidebarOpen, t, view } = shell;
  const [editorDirty, setEditorDirtyState] = useState(false);
  const editorDirtyRef = useRef(false);
  const setEditorDirty = useCallback((dirty: boolean) => {
    editorDirtyRef.current = dirty;
    setEditorDirtyState(dirty);
  }, []);
  useEffect(() => {
    if (view !== "create" && view !== "edit" && view !== "group-create" && view !== "group-edit") setEditorDirty(false);
  }, [view, setEditorDirty]);
  const askDiscard = useCallback(() => confirmDialog({
    title: t("form.discard_title"),
    message: t("form.discard_message"),
    confirmText: t("form.discard"),
    cancelText: t("form.keep_editing"),
    variant: "destructive",
  }), [confirmDialog, t]);
  const confirmDiscard = useCallback(async () => {
    if (!editorDirtyRef.current) return true;
    const discard = await askDiscard();
    if (discard) setEditorDirty(false);
    return discard;
  }, [askDiscard, setEditorDirty]);
  // The rail and the phone tab bar ask too, before they leave Contacts. Only
  // ask there: leaving unmounts the form, and clearing it first would let the
  // Back guard below take its history step back over the navigation.
  useLeaveGuard(() => editorDirtyRef.current, askDiscard);
  const guard = <A extends unknown[]>(action: (...args: A) => unknown) => (...args: A): void => {
    if (!editorDirtyRef.current) {
      action(...args);
      return;
    }
    void confirmDiscard().then((discard) => { if (discard) action(...args); });
  };
  // Leaving the page or going Back asks too.
  useEffect(() => {
    if (!editorDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      // The app lock asks nobody: the page is going to the lock screen.
      if (!isAppLockedNow()) e.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [editorDirty]);
  const handleCancelRef = useRef<() => void>(() => {});
  // Set when the app itself goes Back (to the email it came from): the
  // guard's history entry is in the way then, and is stepped over.
  const leavingRef = useRef(false);
  const backGuard = useCloseOnBack({ active: editorDirty, onBack: () => {
    if (leavingRef.current) {
      leavingRef.current = false;
      window.history.back();
      return;
    }
    void confirmDiscard().then((discard) => {
      if (discard) handleCancelRef.current();
      else backGuard.rearm();
    });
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

  // Panel resize state - sidebar (categories)
  return { editorDirty, setEditorDirtyState, editorDirtyRef, setEditorDirty, askDiscard, confirmDiscard, guard, handleCancelRef, leavingRef, backGuard, routerBack, fromDrawer };
}

export type ContactsEditorGuard = ReturnType<typeof useContactsEditorGuard>;
