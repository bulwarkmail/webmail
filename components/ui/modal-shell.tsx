"use client";

import type { HTMLAttributes, ReactNode } from "react";
import { useFocusTrap } from "@/hooks/use-focus-trap";
import { ModalWindow } from "@/components/ui/dialog-surface";

type DivProps = HTMLAttributes<HTMLDivElement> & { [data: `data-${string}`]: string | undefined };

export interface ModalShellProps {
  /** The window's title in the desktop app, where the modal gets a window of its own. */
  title: string;
  /**
   * Closing the modal: the user closed its window, pressed Escape (unless
   * `escape` is false) or pressed on the backdrop (with `closeOnBackdrop`).
   */
  onClose: () => void;
  /** Mounted but closed draws nothing. Default true. */
  open?: boolean;
  /** Escape closes it through `onClose`. False when the modal answers Escape itself. Default true. */
  escape?: boolean;
  /** A press on the backdrop itself (not on the panel) closes it. Default false. */
  closeOnBackdrop?: boolean;
  /** The focus goes back to where it was when the modal closes. Default true. */
  restoreFocus?: boolean;
  /** Where the focus goes on open, instead of the first control; gets the panel. */
  initialFocus?: (panel: HTMLDivElement) => HTMLElement | null | undefined;
  role?: "dialog" | "alertdialog";
  labelledBy?: string;
  describedBy?: string;
  /** Classes of the dimmed layer over the page; the modal's own z-index and blur go here. */
  backdropClassName: string;
  /** Classes of the panel. */
  className: string;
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
  open = true,
  escape = true,
  closeOnBackdrop = false,
  restoreFocus = true,
  initialFocus,
  role = "dialog",
  labelledBy,
  describedBy,
  backdropClassName,
  className,
  backdropProps,
  panelProps,
  children,
}: ModalShellProps) {
  const panelRef = useFocusTrap({
    isActive: open,
    onEscape: escape ? onClose : undefined,
    restoreFocus,
    initialFocus: initialFocus ? () => (panelRef.current ? initialFocus(panelRef.current) : null) : undefined,
  });

  if (!open) return null;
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
          {children}
        </div>
      </div>
    </ModalWindow>
  );
}
