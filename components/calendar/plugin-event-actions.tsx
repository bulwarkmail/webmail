"use client";

import { useState } from "react";
import { Loader2, iconForName } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { usePluginActions } from "@/components/plugins/plugin-actions";
import { runPluginActionForResult } from "@/lib/plugin-sandbox/action-result";
import { isWebLink } from "@/lib/plugin-sandbox/slot-callbacks";
import { surfaceText } from "@/lib/plugin-sandbox/surface-data";
import { cn } from "@/lib/cn";

// Buttons plugins put in the event form as data (api.ui.setActions on
// calendar-event-actions), drawn by the form itself: no frame per form. A
// click may answer with a meeting link or a location for the form to fill,
// checked here: a link must be a plain http(s) address, a location text.

/** What a click may hand back for the form, checked; anything else is ignored. */
export function eventActionResult(value: unknown): { virtualLocation?: string; location?: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const v = value as Record<string, unknown>;
  const out: { virtualLocation?: string; location?: string } = {};
  if (isWebLink(v.virtualLocation, 2000)) out.virtualLocation = v.virtualLocation;
  const location = surfaceText(v.location, 500);
  if (location) out.location = location;
  return out;
}

export function PluginEventActions({ eventData, setVirtualLocation, setLocation, className }: {
  eventData: Record<string, unknown>;
  setVirtualLocation: (value: string) => void;
  setLocation: (value: string) => void;
  className?: string;
}) {
  const surface = "calendar-event-actions";
  const actions = usePluginActions(surface);
  const [busy, setBusy] = useState<string | null>(null);
  if (actions.length === 0) return null;
  return (
    <div className={cn("flex flex-wrap gap-2", className)} data-plugin-event-actions="">
      {actions.map((action) => {
        const key = `${action.pluginId}:${action.id}`;
        const Icon = action.icon ? iconForName(action.icon) : undefined;
        return (
          <Button
            key={key}
            type="button"
            variant="outline"
            size="sm"
            className="gap-1.5 tap:min-h-11"
            disabled={busy === key}
            aria-busy={busy === key || undefined}
            data-plugin-event-action={key}
            onClick={async () => {
              setBusy(key);
              try {
                const result = eventActionResult(await runPluginActionForResult(action.pluginId, surface, action.id, { eventData }));
                if (result.virtualLocation) setVirtualLocation(result.virtualLocation);
                if (result.location) setLocation(result.location);
              } finally {
                setBusy((current) => (current === key ? null : current));
              }
            }}
          >
            {busy === key
              ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              : Icon && <Icon className="h-4 w-4" aria-hidden />}
            {action.label}
          </Button>
        );
      })}
    </div>
  );
}
