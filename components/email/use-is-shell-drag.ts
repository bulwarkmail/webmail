"use client";

import { useCallback } from "react";
import { dragKindFromTypes } from "@/components/pro/pro-shell-drop";
import { useIsPaneScoped } from "@/hooks/use-pane-context";

// A Pro tab, message or folder dragged across a composer tab is on its way to
// the pane or the split edge: those drags belong to the shell. There is no shell
// outside Pro, and the composer stops them like any other drag: a message row
// carries its subject as text, which To and Subject would take.
export function useIsShellDrag() {
  const isPaneScoped = useIsPaneScoped();
  return useCallback((e: React.DragEvent) => isPaneScoped && dragKindFromTypes(e.dataTransfer.types) !== null, [isPaneScoped]);
}
