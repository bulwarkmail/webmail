"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ANSWER_GUARD_MS, InlineQuestion } from "@/components/ui/ask-in-place";
import type { ConfirmOptions } from "@/hooks/use-confirm-dialog";
import { usePromiseDialog } from "@/hooks/use-promise-dialog";
import { isFullCatalogReady, waitForFullCatalog } from "@/i18n/catalog-ready";
import { isShown } from "@/lib/keyboard";

/** For a `buttonRow` in a Dialog's footer: the question fills the footer from edge to edge. */
export const DIALOG_FOOTER_QUESTION = "-mx-6 -mb-6 w-[calc(100%+3rem)] rounded-b-lg border-t border-border px-6 py-4";

type RowQuestion = Pick<ConfirmOptions, "message" | "confirmText" | "cancelText" | "variant"> & { title?: string };

/** The question while its row is on the page. The form can go with it (saved with Enter): that answers no. */
function AskedInRow({ question, onAnswer, onGone, className }: {
  question: RowQuestion;
  onAnswer: (yes: boolean) => void;
  onGone: (question: RowQuestion) => void;
  className?: string;
}) {
  const shown = useRef(false);
  const latest = useRef({ question, onGone });
  useLayoutEffect(() => { latest.current = { question, onGone }; });
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
      // A tick later, as it may only be drawn again.
      setTimeout(() => { if (!shown.current) latest.current.onGone(latest.current.question); }, 0);
    };
  }, []);
  return <InlineQuestion {...question} onAnswer={onAnswer} className={className} />;
}

/**
 * The questions of an editor, asked in its button row: closing it with unsaved input
 * (R5) asks Keep editing / Discard there, and `askInRow` asks what else has to be
 * confirmed. The editor keeps `buttonRow` on the page while it holds input.
 *
 * Closing once more while the row asks (Escape, the cross, a click outside) answers no.
 * So does going on with `draft`, what the editor holds: the question was about the input
 * as it was.
 *
 * ```tsx
 * const { confirmDiscard, buttonRow } = useDiscardChanges(draft);
 * const close = async () => { if (await confirmDiscard(dirty)) onClose(); };
 * <Dialog onClose={() => void close()} footer={buttonRow(<>…</>, DIALOG_FOOTER_QUESTION)}>
 * ```
 */
export function useDiscardChanges(draft?: unknown) {
  const t = useTranslations("settings");
  const { request, open, answer, close } = usePromiseDialog<RowQuestion, boolean>(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  const askedAt = useRef<number | null>(null);

  const settle = useCallback((yes: boolean) => {
    askedAt.current = null;
    answer(yes);
    close();
  }, [answer, close]);

  // Only this question: another one may have been asked since.
  const asking = useRef(request);
  useLayoutEffect(() => { asking.current = request; });
  const withdraw = useCallback((question: RowQuestion) => {
    if (asking.current === question) settle(false);
  }, [settle]);

  const askInRow = useCallback(async (question: RowQuestion) => {
    // The editor may be drawn in a window of its own.
    opener.current = (rowRef.current?.ownerDocument ?? document).activeElement;
    close();
    askedAt.current = performance.now();
    return open(question);
  }, [open, close]);

  const confirmDiscard = useCallback(
    async (dirty: boolean) => {
      if (askedAt.current !== null) {
        // The second half of a double click on the cross leaves the question there.
        if (performance.now() - askedAt.current >= ANSWER_GUARD_MS) settle(false);
        return false;
      }
      if (!dirty) return true;
      if (!isFullCatalogReady()) await waitForFullCatalog();
      return askInRow({
        message: t("unsaved_changes"),
        confirmText: t("discard"),
        cancelText: t("keep_editing"),
        variant: "destructive",
      });
    },
    [askInRow, settle, t]
  );

  useEffect(() => {
    if (askedAt.current !== null) settle(false);
  }, [draft, settle]);

  // The focus goes back to where it was, else into the dialog, unless the user moved it.
  const asked = useRef(false);
  useLayoutEffect(() => {
    if (request) {
      asked.current = true;
      return;
    }
    if (!asked.current) return;
    asked.current = false;
    const row = rowRef.current;
    if (!row) return;
    const doc = row.ownerDocument;
    const isFree = () => !doc.activeElement || doc.activeElement === doc.body;
    for (const el of [opener.current, row.closest('[role="dialog"]'), row.querySelector("button:not(:disabled)")]) {
      if (!isFree()) return;
      if (el && el !== doc.body && isShown(el)) (el as HTMLElement).focus({ preventScroll: true });
    }
  }, [request]);

  /** Draws the editor's buttons, or the question in their place while it asks. */
  const buttonRow = (buttons: ReactNode, className?: string) => (
    <>
      {/* Hidden, not removed: what is chosen in the row stays. */}
      <div ref={rowRef} className={request ? "hidden" : "contents"}>{buttons}</div>
      {request && <AskedInRow question={request} onAnswer={settle} onGone={withdraw} className={className} />}
    </>
  );

  return { confirmDiscard, askInRow, buttonRow };
}

/** `buttonRow` of `useDiscardChanges`, for a form whose host asks. */
export type ButtonRow = ReturnType<typeof useDiscardChanges>["buttonRow"];
