"use client";

import { useLayoutEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { documentHandle, useOpenDocumentsStore } from "@/stores/open-documents-store";

/**
 * The place a document is shown in: a tab's or a window's. The editor's frame lives in the
 * layout (DocumentHost) and is laid over it. Tab goes through here into the editor, whose
 * frame comes last in the page.
 */
export function DocumentPane({ documentKey: key, shown = true, className }: { documentKey: string; shown?: boolean; className?: string }) {
  const [pane, setPane] = useState<HTMLDivElement | null>(null);
  const open = useOpenDocumentsStore((s) => s.documents.some((entry) => entry.key === key));
  useLayoutEffect(() => {
    if (!pane || !shown || !open) return;
    useOpenDocumentsStore.getState().attach(key, pane);
    return () => useOpenDocumentsStore.getState().detach(pane);
  }, [key, pane, shown, open]);
  return (
    <div
      ref={setPane}
      data-document-pane=""
      tabIndex={open ? 0 : -1}
      onFocus={() => documentHandle(key)?.focus()}
      className={cn("relative min-h-0 flex-1 bg-background outline-none", className)}
    />
  );
}
