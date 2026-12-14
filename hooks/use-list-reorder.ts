"use client";

import { useCallback, useRef, useState, type DragEvent } from "react";

/** A copy of `list` with the item at `from` moved to `to`. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/** What useListReorder puts on a row. */
export interface ListRowDragProps {
  draggable: boolean;
  onDragStart: (e: DragEvent) => void;
  onDragOver: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
  onDragEnd: () => void;
}

/**
 * Reordering a list by dragging its rows and by the Move up / Move down
 * buttons (MoveButtons), which both end in `onMove(from, to)`. A move to the
 * same place or off either end does nothing.
 *
 * ```tsx
 * const reorder = useListReorder(items.length, (from, to) => save(moveItem(items, from, to)));
 * <li {...reorder.rowProps(index)} className={cn(reorder.dragOverIndex === index && "border-primary")}>
 *   <MoveButtons index={index} count={items.length} name={item.name} onMove={reorder.move} />
 * ```
 */
export function useListReorder(count: number, onMove: (from: number, to: number) => void) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  // Read in the drop handler, which may run before the drag start's render.
  const draggedRef = useRef<number | null>(null);

  const move = useCallback((from: number, to: number) => {
    if (from === to || to < 0 || to >= count) return;
    onMove(from, to);
  }, [count, onMove]);

  const end = () => {
    draggedRef.current = null;
    setDragIndex(null);
    setDragOverIndex(null);
  };

  const rowProps = (index: number): ListRowDragProps => ({
    draggable: true,
    onDragStart: (e: DragEvent) => {
      draggedRef.current = index;
      setDragIndex(index);
      e.dataTransfer.effectAllowed = "move";
      // Firefox starts no drag without data.
      e.dataTransfer.setData("text/plain", String(index));
    },
    onDragOver: (e: DragEvent) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setDragOverIndex(index);
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      const from = draggedRef.current;
      end();
      if (from !== null) move(from, index);
    },
    onDragEnd: end,
  });

  return {
    /** The row being dragged, or null. */
    dragIndex,
    /** The row the drag is over, or null. */
    dragOverIndex,
    /** For MoveButtons, and any other way to move a row. */
    move,
    /** Spread on each row. */
    rowProps,
  };
}
