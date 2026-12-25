"use client";

import { createContext, useContext, useState, useCallback, useMemo, useRef, ReactNode } from "react";
import { Email } from "@/lib/jmap/types";
import { dragDropHooks } from "@/lib/plugin-hooks";
import type { RowAction } from "@/lib/conversation-row";
import type { StoreApi } from "zustand";
import type { EmailStore } from "@/stores/email/types";

interface DragDropState {
  isDragging: boolean;
  draggedEmails: Email[];
  dragCount: number;
  sourceMailboxId: string | null;
  /**
   * Dragged conversation rows: what each row action takes of them
   * (lib/conversation-row.ts), for a drop that is an Archive or a Spam.
   * Null for messages dragged alone.
   */
  rowFor: ((action: RowAction) => Email[]) | null;
  /** The mail store of the list they were dragged from, when that is a folder's own tab. */
  from: StoreApi<EmailStore> | null;
}

interface DragDropContextValue extends DragDropState {
  startDrag: (emails: Email[], sourceMailboxId: string, rowFor?: (action: RowAction) => Email[], from?: StoreApi<EmailStore>) => void;
  endDrag: () => void;
  /** A drop target accepted the dragged messages. */
  markDropped: () => void;
}

const initialState: DragDropState = {
  isDragging: false,
  draggedEmails: [],
  dragCount: 0,
  sourceMailboxId: null,
  rowFor: null,
  from: null,
};

const DragDropContext = createContext<DragDropContextValue | null>(null);

/** One drag for all it surrounds: inside another one it adds nothing, so a message goes from tab to tab. */
export function DragDropProvider({ children }: { children: ReactNode }) {
  const outer = useContext(DragDropContext);
  return outer ? children : <DragDropHolder>{children}</DragDropHolder>;
}

function DragDropHolder({ children }: { children: ReactNode }) {
  const [state, setState] = useState<DragDropState>(initialState);
  // The drag plugins were told about; endDrag runs more than once per drag
  // (the drop target and the dragged row both call it).
  const current = useRef<{ ids: string[]; dropped: boolean } | null>(null);

  const startDrag = useCallback((emails: Email[], sourceMailboxId: string, rowFor?: (action: RowAction) => Email[], from?: StoreApi<EmailStore>) => {
    current.current = { ids: emails.map((e) => e.id), dropped: false };
    void dragDropHooks.onDragStart.emit({ kind: "email", ids: current.current.ids });
    setState({
      isDragging: true,
      draggedEmails: emails,
      dragCount: emails.length,
      sourceMailboxId,
      rowFor: rowFor ?? null,
      from: from ?? null,
    });
  }, []);

  const endDrag = useCallback(() => {
    const drag = current.current;
    current.current = null;
    if (drag) void dragDropHooks.onDragEnd.emit({ kind: "email", ids: drag.ids, dropped: drag.dropped });
    setState(initialState);
  }, []);

  const markDropped = useCallback(() => {
    if (current.current) current.current.dropped = true;
  }, []);

  // The provider re-renders with the mail view; a new value object each time
  // would re-render every message row and folder that reads the context.
  const value = useMemo(
    () => ({ ...state, startDrag, endDrag, markDropped }),
    [state, startDrag, endDrag, markDropped],
  );

  return (
    <DragDropContext.Provider value={value}>
      {children}
    </DragDropContext.Provider>
  );
}

export function useDragDropContext() {
  const context = useContext(DragDropContext);
  if (!context) {
    throw new Error("useDragDropContext must be used within DragDropProvider");
  }
  return context;
}
