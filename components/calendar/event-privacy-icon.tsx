"use client";

import { useTranslations } from "next-intl";
import { EyeOff, Lock } from "@/components/icons";
import { cn } from "@/lib/cn";
import type { CalendarEvent } from "@/lib/jmap/types";

/** "Private" or "Hidden" for an event people the calendar is shared with can't fully see; null for a public one. `t` is the "calendar" namespace. */
export function eventPrivacyLabel(privacy: CalendarEvent["privacy"] | undefined, t: ReturnType<typeof useTranslations>): string | null {
  if (privacy === "private") return t("form.visibility_private");
  if (privacy === "secret") return t("form.visibility_secret");
  return null;
}

/** A padlock after the title of a private event and a crossed-out eye after a hidden one. */
export function EventPrivacyIcon({ privacy, className }: { privacy: CalendarEvent["privacy"] | undefined; className?: string }) {
  const t = useTranslations("calendar");
  const label = eventPrivacyLabel(privacy, t);
  if (!label) return null;
  const Icon = privacy === "private" ? Lock : EyeOff;
  return (
    <span role="img" aria-label={label} title={label} data-event-privacy={privacy} className={cn("inline-flex shrink-0", className)}>
      <Icon aria-hidden="true" className="h-3 w-3" />
    </span>
  );
}
