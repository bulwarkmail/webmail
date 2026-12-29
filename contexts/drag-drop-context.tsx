"use client";

import { createContext, useContext, useState, useCallback, useMemo, useRef, ReactNode } from "react";
import { Email } from "@/lib/jmap/types";
import { dragDropHooks } from "@/lib/plugin-hooks";
import { openPlace, useEmailStore } from "@/stores/email-store";

interface DragDropState {
  isDragging: boolean;
  draggedEmails: Email[];
  dragCount: number;
  sourceMailboxId: string | null;
}

interface DragDropContextValue extends DragDropState {
  startDrag: (emails: Email[], sourceMailboxId: string) => void;
  endDrag: () => void;
  /** A drop target accepted the dragged messages. Throws once another folder is open: they are not of that one. */
  markDropped: () => void;
}

const initialState: DragDropState = {
  isDragging: false,
  draggedEmails: [],
  dragCount: 0,
  sourceMailboxId: null,
};

const DragDropContext = createContext<DragDropContextValue | null>(null);

export function DragDropProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<DragDropState>(initialState);
  // The drag plugins were told about; endDrag runs more than once per drag
  // (the drop target and the dragged row both call it).
  const current = useRef<{ ids: string[]; dropped: boolean; startedIn: string } | null>(null);

  const startDrag = useCallback((emails: Email[], sourceMailboxId: string) => {
    current.current = { ids: emails.map((e) => e.id), dropped: false, startedIn: openPlace(useEmailStore.getState()) };
    void dragDropHooks.onDragStart.emit({ kind: "email", ids: current.current.ids });
    setState({
      isDragging: true,
      draggedEmails: emails,
      dragCount: emails.length,
      sourceMailboxId,
    });
  }, []);

  const endDrag = useCallback(() => {
    const drag = current.current;
    current.current = null;
    if (drag) void dragDropHooks.onDragEnd.emit({ kind: "email", ids: drag.ids, dropped: drag.dropped });
    setState(initialState);
  }, []);

  const markDropped = useCallback(() => {
    if (!current.current) return;
    if (current.current.startedIn !== openPlace(useEmailStore.getState())) throw new Error("another folder was opened during the drag");
    current.current.dropped = true;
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
