"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import { answerSaveRequests, saveDraftsEverywhere } from "@/lib/save-drafts-everywhere";
import { addSignOutGate } from "@/lib/sign-out-cleanup";

/** How long a sign-out waits for the open composers to save. */
const SIGN_OUT_FLUSH_MS = 5000;

/**
 * Before a sign-out the user asked for, every open composer saves its draft, also the
 * ones on tabs behind others and in other windows: the sign-out closes them all. One that can't be saved
 * stops it with a question. An automatic sign-out saves by itself (SessionTimeoutGuard,
 * saveDraftsBeforeExpiry) and asks nobody.
 */
export function UnsavedDraftsGate() {
  const tClosing = useTranslations("desktopUi.closing");
  const tSession = useTranslations("session_limits");
  const tSignOut = useTranslations("offline.signout");
  const { dialogProps, confirm } = useConfirmDialog();
  const tDocuments = useTranslations("documents");
  const ask = useRef((_documents: string[]) => Promise.resolve(true));
  ask.current = (documents) => confirm({
    title: tClosing("unsaved_title"),
    message: documents.length > 0 ? tDocuments("not_confirmed", { names: documents.join(", ") }) : tSession("drafts_not_saved"),
    confirmText: tSignOut("confirm"),
    variant: "destructive",
  });

  useEffect(() => addSignOutGate(async () => {
    const { ok, documents } = await saveDraftsEverywhere(SIGN_OUT_FLUSH_MS);
    return ok || ask.current(documents);
  }), []);
  useEffect(() => answerSaveRequests(), []);

  return <ConfirmDialog {...dialogProps} />;
}
