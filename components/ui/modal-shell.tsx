"use client";

import type { HTMLAttributes, ReactNode } from "react";
import { useFocusTrap } from "@/hooks/use-focus-trap";
import { useAnswerGuard } from "@/hooks/use-answer-guard";
import { InDialogContext, ModalWindow } from "@/components/ui/dialog-surface";

type DivProps = HTMLAttributes<HTMLDivElement> & { [data: `data-${string}`]: string | undefined };

export interface ModalShellProps {
  /** The window's title in the desktop app, where the modal gets a window of its own. */
  title: string;
  /**
   * Closing the modal: the user closed its window, pressed Escape (unless
   * `escape` is false) or pressed on the backdrop (with `closeOnBackdrop`).
   */
  onClose: () => void;
  /** Escape closes it through `onClose`. False when the modal answers Escape itself. Default true. */
  escape?: boolean;
  /** A press on the backdrop itself (not on the panel) closes it. Default false. */
  closeOnBackdrop?: boolean;
  /** The focus goes back to where it was when the modal closes. Default true. */
  restoreFocus?: boolean;
  role?: "dialog" | "alertdialog";
  labelledBy?: string;
  describedBy?: string;
  /** Classes of the dimmed layer over the page; the modal's own z-index and blur go here. */
  backdropClassName: string;
  /** Classes of the panel. */
  className: string;
  /**
   * For a question whose answer lasts and can open by itself: names the question
   * shown, and keys and presses count only once it has been in view for a moment
   * (use-answer-guard.ts). It takes the focus only once it is on top. Give the shell the same value as its `key`, so the
   * focus starts afresh for the next question.
   */
  answerGuard?: string;
  /** More attributes for the backdrop (a test id, a key handler). */
  backdropProps?: DivProps;
  /** More attributes for the panel (a test id, a data marker). */
  panelProps?: DivProps;
  children: ReactNode;
}

/**
 * A modal that draws its own overlay rather than the shared Dialog card:
 * the backdrop and panel keep their own look, and get what every modal
 * needs - a window of its own in the desktop app (ModalWindow), the focus
 * trapped inside and given back, Escape, and `aria-modal`, which keeps the
 * page's shortcuts off (lib/keyboard.ts).
 */
export function ModalShell({
  title,
  onClose,
  escape = true,
  closeOnBackdrop = false,
  restoreFocus = true,
  role = "dialog",
  labelledBy,
  describedBy,
  answerGuard,
  backdropClassName,
  className,
  backdropProps,
  panelProps,
  children,
}: ModalShellProps) {
  const panelRef = useFocusTrap({
    isActive: true,
    onEscape: escape ? onClose : undefined,
    restoreFocus,
    waitUntilOnTop: answerGuard !== undefined,
    initialFocus: () => panelRef.current?.querySelector<HTMLElement>('[data-initial-focus]'),
  });
  useAnswerGuard(answerGuard ?? null, panelRef);

  return (
    <ModalWindow title={title} onClose={onClose}>
      <div
        data-modal-backdrop=""
        className={backdropClassName}
        {...backdropProps}
        onMouseDown={closeOnBackdrop ? (e) => { if (e.target === e.currentTarget) onClose(); } : backdropProps?.onMouseDown}
      >
        <div
          ref={panelRef}
          role={role}
          aria-modal="true"
          aria-labelledby={labelledBy}
          aria-describedby={describedBy}
          className={className}
          {...panelProps}
        >
          <InDialogContext.Provider value={true}>{children}</InDialogContext.Provider>
        </div>
      </div>
    </ModalWindow>
  );
}
