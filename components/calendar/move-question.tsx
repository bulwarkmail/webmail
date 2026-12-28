"use client";

import { useEffect, useRef } from "react";
import { AnchoredPopover, useIsPhoneViewport, type PopoverAnchorRect } from "@/components/ui/anchored-popover";
import { InlineQuestion } from "@/components/ui/ask-in-place";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

export interface MoveQuestionRequest {
  title: string;
  message: string;
  confirmText: string;
  eventId: string;
  /** The event on screen, or null when it isn't drawn. */
  anchorRect: PopoverAnchorRect | null;
}

/** Asks about a drag or resize of a meeting beside the event; in a dialog on phones, or when the event isn't on screen. */
export function MoveQuestion({ request, onAnswer, onClose }: {
  request: MoveQuestionRequest | null;
  onAnswer: (yes: boolean) => void;
  onClose: () => void;
}) {
  const isPhone = useIsPhoneViewport();
  const beside = request?.anchorRect && !isPhone ? request : null;
  // The focus was in the popover: back to the event it was about.
  const askedAbout = useRef<string | null>(null);
  useEffect(() => {
    const id = askedAbout.current;
    askedAbout.current = beside?.eventId ?? null;
    if (!id || beside) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    document.querySelector<HTMLElement>(`[data-event-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  }, [beside]);
  if (beside) {
    return (
      <AnchoredPopover
        anchorRect={beside.anchorRect!}
        onClose={onClose}
        label={beside.title}
        width={320}
        align="center"
        testId="move-question"
      >
        <InlineQuestion
          title={beside.title}
          message={beside.message}
          confirmText={beside.confirmText}
          onAnswer={(yes) => { onAnswer(yes); onClose(); }}
          className="bg-transparent py-3"
        />
      </AnchoredPopover>
    );
  }
  return (
    <ConfirmDialog
      isOpen={request !== null}
      onClose={onClose}
      onConfirm={() => onAnswer(true)}
      title={request?.title ?? ""}
      message={request?.message ?? ""}
      confirmText={request?.confirmText}
    />
  );
}
