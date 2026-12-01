"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { toast } from "@/stores/toast-store";
import { ensureNewsletterRouting } from "@/lib/newsletters";
import type { IJMAPClient } from "@/lib/jmap/client-interface";

/** Install delivery-time routing for each connected personal account. */
export function NewsletterRoutingHost() {
  const client = useAuthStore((s) => s.client);
  const authenticated = useAuthStore((s) => s.isAuthenticated);
  const revision = useAuthStore((s) => s.connectedAccountsRevision);
  const attempted = useRef(new WeakSet<IJMAPClient>());
  const t = useTranslations("newsletters");
  useEffect(() => {
    if (!authenticated || !client) return;
    const clients = new Set([
      client,
      ...useAuthStore.getState().getAllConnectedClients().values(),
    ]);
    for (const target of clients) {
      if (attempted.current.has(target)) continue;
      if (
        "isOfflineOnly" in target &&
        typeof target.isOfflineOnly === "function" &&
        target.isOfflineOnly()
      )
        continue;
      attempted.current.add(target);
      void ensureNewsletterRouting(target)
        .then(() => {
          if (useAuthStore.getState().client === target) {
            void useEmailStore.getState().fetchMailboxes(target);
            void useEmailStore.getState().refreshCurrentMailbox(target);
          }
        })
        .catch((error) => {
          // A background login reports its setup failure when its folder is
          // opened, rather than interrupting the account currently on screen.
          if (useAuthStore.getState().client !== target) return;
          toast.error(
            t("routing_error"),
            error instanceof Error ? error.message : undefined,
          );
        });
    }
  }, [client, authenticated, revision, t]);
  return null;
}
