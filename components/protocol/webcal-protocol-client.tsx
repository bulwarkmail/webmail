"use client";

import { openFallbackAppTab, protocolPathPrefix, returnToSourcePage, shouldOpenFallbackAppTab } from "@/components/protocol/protocol-page";
import { useEffect } from "react";
import { parseWebcal } from "@/lib/protocol-handlers/webcal";
import { savePendingWebcal } from "@/lib/protocol-handlers/session";
import { useSettingsStore } from "@/stores/settings-store";
import { CalendarSkeleton, type CalendarSkeletonText } from "@/components/boot-skeleton/calendar-skeleton";
import type { RailLabels } from "@/components/boot-skeleton/shell";

interface WebcalProtocolClientProps {
  openingText: string;
  /** Rail labels for the phone bottom bar (sidebar.*). */
  labels?: RailLabels;
  /** The calendar skeleton's words (calendar.*). */
  text?: CalendarSkeletonText;
}

export function WebcalProtocolClient({ openingText, labels, text }: WebcalProtocolClientProps) {
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get("url");
    const isFallbackAppTab = params.get("fallback") === "1";

    if (raw) {
      const parsed = parseWebcal(raw);
      if (parsed) {
        if (!isFallbackAppTab
          && useSettingsStore.getState().protocolOpenMode === "new-tab"
          && shouldOpenFallbackAppTab()
          && openFallbackAppTab("webcal", raw)) {
          returnToSourcePage();
          return;
        }

        savePendingWebcal(parsed);
      }
    }

    window.location.replace(`${protocolPathPrefix("webcal")}/calendar`);
  }, []);

  // The calendar is where this goes next: its skeleton, with "Opening…" as
  // the page's status.
  return <CalendarSkeleton label={openingText} labels={labels} text={text} />;
}
