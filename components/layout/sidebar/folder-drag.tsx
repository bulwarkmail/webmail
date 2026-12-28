"use client";

import { createContext, useContext } from "react";
import type { Mailbox } from "@/lib/jmap/types";
import { FOLDER_MOVE_DRAG_MIME } from "@/lib/folder-tree-dnd";

export interface FolderDragContextValue {
  /** True on desktop fine-pointer when sidebar folder dragging is active. */
  enabled: boolean;
  /** The folder currently being dragged in the sidebar, or null. */
  draggedFolder: Mailbox | null;
  /** Active login's mailboxes for move validation. */
  mailboxes: Mailbox[];
  /** Records the pointer position (and pointerType) where a press started on a draggable folder row. */
  recordPointerDown: (e: Pick<React.PointerEvent, "clientX" | "clientY"> & { pointerType?: string }) => void;
  /** Clears a recorded press when the pointer is released without starting a drag. */
  clearPointerDown: (resetTouch?: boolean) => void;
  /** True when the current gesture started from a touch pointer (excluded from folder dragging). */
  isTouchGesture: () => boolean;
  /** True once the drag has moved past FOLDER_DRAG_THRESHOLD_PX (or had no pointerDown). */
  movedPastThreshold: (e: Pick<React.DragEvent, "clientX" | "clientY">) => boolean;
  /** Starts dragging `mailbox` to reparent it in the sidebar. */
  startFolderDrag: (mailbox: Mailbox, e: React.DragEvent) => void;
  /** Ends the current sidebar folder drag. */
  endFolderDrag: () => void;
  /** Drops the currently dragged folder under `newParentId` (null = top level). */
  dropOnParent: (newParentId: string | null) => void;
}

export const FolderDragContext = createContext<FolderDragContextValue | null>(null);
export const useFolderDrag = () => useContext(FolderDragContext);

/** True when the drag event carries a sidebar folder-move payload. */
export function carriesFolderMove(e: React.DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes(FOLDER_MOVE_DRAG_MIME);
}
