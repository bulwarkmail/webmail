"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import { flushComposers } from "@/lib/compose-flush-registry";
import { addSignOutGate } from "@/lib/sign-out-cleanup";

/** How long a sign-out waits for the open composers to save. */
const SIGN_OUT_FLUSH_MS = 5000;

/**
 * Before a sign-out the user asked for, every open composer saves its draft, also the
 * ones on tabs behind others: the sign-out closes them all. One that can't be saved
 * stops it with a question. An automatic sign-out saves by itself (SessionTimeoutGuard,
 * saveDraftsBeforeExpiry) and asks nobody.
 */
export function UnsavedDraftsGate() {
  const tClosing = useTranslations("desktopUi.closing");
  const tSession = useTranslations("session_limits");
  const tSignOut = useTranslations("offline.signout");
  const { dialogProps, confirm } = useConfirmDialog();
  const ask = useRef(() => Promise.resolve(true));
  ask.current = () => confirm({
    title: tClosing("unsaved_title"),
    message: tSession("drafts_not_saved"),
    confirmText: tSignOut("confirm"),
    variant: "destructive",
  });

  useEffect(() => addSignOutGate(async () => {
    const result = await flushComposers(SIGN_OUT_FLUSH_MS);
    return (result.failed === 0 && !result.timedOut) || ask.current();
  }), []);

  return <ConfirmDialog {...dialogProps} />;
}
