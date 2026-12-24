"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Cloud, CloudOff, RefreshCw } from "@/components/icons";
import { RailUnfoldButton } from "@/components/layout/navigation-rail/rail-fold";
import { StorageQuotaCircle } from "@/components/layout/navigation-rail/storage-quota-circle";
import { SidePanelToggle } from "@/components/layout/side-panel-toggle";
import { useConnectionState } from "@/hooks/use-connection-state";
import { useActivityStore } from "@/lib/activity";
import { useAuthStore } from "@/stores/auth-store";
import { useCalendarStore } from "@/stores/calendar-store";
import { useEmailStore } from "@/stores/email-store";

/** What is over sooner is not worth a word: it would only flicker. */
const ACTIVITY_DELAY_MS = 300;

type ShownActivity = "sending" | "saving" | "loading";

function useShownActivity(): ShownActivity | null {
  const sending = useActivityStore((s) => s.sending > 0);
  const saving = useActivityStore((s) => s.saving > 0);
  const loadingMail = useEmailStore((s) => s.isLoading || s.isLoadingMore || s.isLoadingEmail);
  const loadingEvents = useCalendarStore((s) => s.isLoadingEvents);
  const now: ShownActivity | null = sending ? "sending" : saving ? "saving" : loadingMail || loadingEvents ? "loading" : null;
  const [shown, setShown] = useState<ShownActivity | null>(null);
  useEffect(() => {
    if (now === null) {
      setShown(null);
      return;
    }
    const timer = window.setTimeout(() => setShown(now), ACTIVITY_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [now]);
  return now && shown;
}

/**
 * The bar at the window's foot (setting `statusBar`, which a theme turns on): connection,
 * what is being loaded, sent or saved, storage, and the buttons for the folded rail and the
 * side panel. What it says is announced elsewhere (use-mail-status-announcements), so it is
 * no live region.
 */
export function StatusBar() {
  const t = useTranslations("shell_bars");
  const tCommon = useTranslations("common");
  const tComposer = useTranslations("email_composer");
  const { offline } = useConnectionState();
  const reconnecting = useAuthStore((s) => s.connectionLost);
  const quota = useEmailStore((s) => s.quota);
  const activity = useShownActivity();
  const connection = offline ? "offline" : reconnecting ? "reconnecting" : "online";
  const ConnectionIcon = offline ? CloudOff : reconnecting ? RefreshCw : Cloud;
  const says = activity === "sending" ? tComposer("sending") : activity === "saving" ? tComposer("saving") : activity === "loading" ? tCommon("loading") : "";
  return (
    <footer
      data-status-bar=""
      aria-label={t("status_bar")}
      className="flex h-7 shrink-0 items-center gap-2 border-t border-border bg-secondary px-1 text-xs text-muted-foreground"
    >
      <RailUnfoldButton className="h-6 w-6" />
      <span data-status-part="connection" data-state={connection} className="flex shrink-0 items-center gap-1.5 ps-1" title={connection === "online" ? t("online") : undefined}>
        <ConnectionIcon className="h-4 w-4" aria-hidden="true" />
        <span className={connection === "online" ? "sr-only" : undefined}>{t(connection)}</span>
      </span>
      <span data-status-part="activity" data-state={activity ?? "idle"} className="min-w-0 flex-1 truncate">{says}</span>
      {quota && quota.total > 0 && (
        <span data-status-part="quota" className="flex shrink-0 items-center">
          <StorageQuotaCircle quota={quota} usagePercent={Math.min((quota.used / quota.total) * 100, 100)} asBar />
        </span>
      )}
      <SidePanelToggle labelled className="h-6 w-auto max-w-40 gap-1.5 px-1.5 text-xs font-normal" />
    </footer>
  );
}
