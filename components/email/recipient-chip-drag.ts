import { dragOwner, markDrag } from "@/lib/drag-origin";
import type { Recipient } from "@/lib/email-composer-utils";

type Field = "to" | "cc" | "bcc";

export const RECIPIENT_CHIP_MIME = "application/x-recipient-chip";

/** The composer (by its own function) a chip is dragged in: in any other one it is a copy. */
let draggedIn: unknown = null;

export function startChipDrag(transfer: DataTransfer, composer: unknown, recipient: Recipient, fromField: Field, fromIndex: number): void {
  draggedIn = composer;
  transfer.setData(RECIPIENT_CHIP_MIME, JSON.stringify({ recipient, fromField, fromIndex }));
  markDrag(transfer, "");
}

/**
 * The chip dropped on `composer`, null when it comes from no window of this browser.
 * `fromField` is null when it was dragged in another composer, which keeps it.
 */
export function droppedChip(transfer: DataTransfer, composer: unknown): { recipient: Recipient; fromField: Field | null; fromIndex?: number } | null {
  const raw = transfer.getData(RECIPIENT_CHIP_MIME);
  if (!raw || dragOwner(transfer) === null) return null;
  try {
    const chip = JSON.parse(raw) as { recipient: Recipient; fromField: Field; fromIndex?: number };
    return draggedIn === composer ? chip : { recipient: chip.recipient, fromField: null };
  } catch {
    return null;
  }
}
