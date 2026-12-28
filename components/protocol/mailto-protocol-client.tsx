"use client";

import { openFallbackAppTab, protocolPathPrefix, returnToSourcePage, shouldOpenFallbackAppTab } from "@/components/protocol/protocol-page";
import { useEffect } from "react";
import { MailSkeleton } from "@/components/boot-skeleton/mail-skeleton";
import type { RailLabels } from "@/components/boot-skeleton/shell";
import { parseMailto } from "@/lib/protocol-handlers/mailto";
import { requestOpenMailtoInExistingClient, savePendingMailto } from "@/lib/protocol-handlers/session";
import { useSettingsStore } from "@/stores/settings-store";
import { postToServiceWorker } from "@/lib/service-worker-message";

interface MailtoProtocolClientProps {
  openingText: string;
  /** The phone bottom bar's labels for the skeleton. */
  labels?: RailLabels;
}

export function MailtoProtocolClient({ openingText, labels }: MailtoProtocolClientProps) {
  useEffect(() => {
    let cancelled = false;

    async function handleMailto() {
      const params = new URLSearchParams(window.location.search);
      const raw = params.get("url");
      const isFallbackAppTab = params.get("fallback") === "1";
      const openMode = useSettingsStore.getState().protocolOpenMode;
      const parsed = raw ? parseMailto(raw) : null;

      if (parsed) {
        if (!isFallbackAppTab && openMode === "new-tab") {
          if (raw && shouldOpenFallbackAppTab() && openFallbackAppTab("mailto", raw)) {
            returnToSourcePage();
            return;
          }
        } else if (!isFallbackAppTab) {
          const delivered = await requestOpenMailtoInExistingClient(parsed);
          if (cancelled) return;

          if (delivered) {
            postToServiceWorker({ type: "focus-existing-mailto-client" });
            returnToSourcePage();
            return;
          }

          if (raw && shouldOpenFallbackAppTab() && openFallbackAppTab("mailto", raw)) {
            returnToSourcePage();
            return;
          }
        }

        savePendingMailto(parsed);
      }

      window.location.replace(`${protocolPathPrefix("mailto")}/`);
    }

    void handleMailto();

    return () => {
      cancelled = true;
    };
  }, []);

  // The mail page this hands over to, where the composer opens: its skeleton,
  // with the opening text as the status message.
  return <MailSkeleton label={openingText} labels={labels} />;
}
