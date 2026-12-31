"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useIsTabInFront, useOwnsKeyboard } from "@/hooks/use-pane-context";
import { cn } from "@/lib/cn";

export function PreviewArea({ className, children }: { className?: string; children: ReactNode }) {
  const [opener] = useState(() => (typeof document === "undefined" ? null : document.activeElement));
  const ownsKeyboard = useOwnsKeyboard();
  const inFront = useIsTabInFront();
  useEffect(() => () => {
    const at = document.activeElement;
    if (at && at !== document.body) return;
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
  }, [opener]);
  return (
    <div data-preview-area={ownsKeyboard && inFront ? "" : undefined} data-no-pull-refresh="" className={cn("absolute inset-0 z-30", className)}>
      {children}
    </div>
  );
}
