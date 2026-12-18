"use client";

import { useMemo, useState } from "react";
import { Loader2 } from "@/components/icons";
import { iconForName } from "@/components/icons/named";
import { Button } from "@/components/ui/button";
import { usePluginActions } from "@/components/plugins/plugin-actions";
import { runPluginActionForResult } from "@/lib/plugin-sandbox/action-result";
import { isWebLink } from "@/lib/plugin-sandbox/slot-callbacks";
import { surfaceText } from "@/lib/plugin-sandbox/surface-data";
import { findMeetingLink } from "@/lib/event-links";
import { cn } from "@/lib/cn";

// Buttons plugins put in the event form and the event's details as data
// (api.ui.setActions on calendar-event-actions and calendar-event-detail),
// drawn by the calendar itself: no frame per form. An action may name the
// meeting links it is for (hasMeetingLink / notMeetingLink), checked here
// against the event as shown, so Join shows only on events with that
// service's room, without asking the plugin. In the form a click may answer
// with a meeting link or a location to fill, checked here: a link must be a
// plain http(s) address, a location text.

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

/** The meeting link of an event in the form: its meeting link field, else a link in its location or description. */
export function formMeetingLink(fields: { virtualLocation?: string; location?: string; description?: string }): string | null {
  return findMeetingLink({
    virtualLocations: fields.virtualLocation ? { form: { uri: fields.virtualLocation } } : null,
    locations: fields.location ? { form: { name: fields.location } } : null,
    description: fields.description ?? null,
  })?.uri ?? null;
}

type EventSurface = "calendar-event-actions" | "calendar-event-detail";

export function PluginEventActions({ surface = "calendar-event-actions", context, meetingLink, setVirtualLocation, setLocation, className }: {
  surface?: EventSurface;
  /** The click's context: `{ eventData }` in the form, `{ event }` in the details (the slot's props). */
  context: Record<string, unknown>;
  /** The event's meeting link as shown, for the actions' hasMeetingLink / notMeetingLink. */
  meetingLink: string | null;
  setVirtualLocation?: (value: string) => void;
  setLocation?: (value: string) => void;
  className?: string;
}) {
  const filter = useMemo(() => ({ meetingLink }), [meetingLink]);
  const actions = usePluginActions(surface, filter);
  const [busy, setBusy] = useState<string | null>(null);
  if (actions.length === 0) return null;
  return (
    <div className={cn("flex flex-wrap gap-2", className)} data-plugin-event-actions={surface}>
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
                const result = eventActionResult(await runPluginActionForResult(action.pluginId, surface, action.id, context));
                if (result.virtualLocation) setVirtualLocation?.(result.virtualLocation);
                if (result.location) setLocation?.(result.location);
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
