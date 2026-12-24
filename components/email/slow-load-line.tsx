"use client";

import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { SLOW_BODY_LOAD_MS } from "@/lib/slow-load";

/** Says that the message asked for is still on its way, over the one on screen: nothing moves for it. */
export function SlowLoadLine() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_BODY_LOAD_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div
      aria-hidden="true"
      data-loading-next={slow ? '' : undefined}
      className={cn("pointer-events-none absolute inset-x-0 top-0 z-20 h-0.5 bg-primary transition-opacity duration-500", slow ? "opacity-60" : "opacity-0")}
    />
  );
}
