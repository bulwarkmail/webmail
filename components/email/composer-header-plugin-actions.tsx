"use client";

import { useMemo } from "react";
import { PluginActions } from "@/components/plugins/plugin-actions";
import { cn } from "@/lib/cn";

/**
 * Plugin buttons in the composer's top bar (surface composer-header-actions),
 * before the composer's own window buttons, in every form of the composer:
 * docked under a message, full, in a window of its own, in a Pro tab and as
 * quick compose. Icons with their label as tooltip, in the room the title
 * and the bar's own buttons leave; those that don't fit are listed at the
 * end of the composer's Options menu. `shrink` is for the docked reply's
 * cluster, which has no free room of its own.
 */
export function ComposerHeaderPluginActions({ composerId, className, shrink }: { composerId: string | null; className?: string; shrink?: boolean }) {
  const context = useMemo(() => ({ composerId }), [composerId]);
  return (
    <PluginActions
      surface="composer-header-actions"
      context={context}
      compact
      fold={shrink ? "shrink" : true}
      className={cn("justify-end", className)}
      buttonClassName="h-8 w-8 px-0 max-md:h-11 max-md:w-11"
    />
  );
}
