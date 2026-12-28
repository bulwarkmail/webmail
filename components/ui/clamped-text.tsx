"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";

/**
 * Text somebody wrote, in its own direction, cut by `clamp` (a line-clamp
 * class) to a few lines with a toggle when it is longer.
 */
export function ClampedText({ children, clamp, className, showMore, showLess }: {
  children: ReactNode;
  clamp: string;
  className?: string;
  showMore: string;
  showLess: string;
}) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && !expanded) setOverflows(el.scrollHeight > el.clientHeight + 1);
  }, [children, expanded]);
  return (
    <div className="min-w-0 flex-1">
      <p ref={ref} dir="auto" className={cn("whitespace-pre-line break-words", className, !expanded && clamp)}>{children}</p>
      {(overflows || expanded) && (
        <button type="button" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded} className="mt-1 text-xs font-medium text-primary hover:underline">
          {expanded ? showLess : showMore}
        </button>
      )}
    </div>
  );
}
