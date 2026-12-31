"use client";

import { useCallback, type MouseEvent } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { useConnectionState } from "@/hooks/use-connection-state";
import { withBasePath } from "@/lib/browser-navigation";
import { pageLoads } from "@/lib/page-loads";
import { toast } from "@/stores/toast-store";

/**
 * Opens Settings, or goes along with the click on a link to it (`event`). Without a connection and
 * without a copy of the page on this device, the browser would put its error page in the app's
 * place: the user stays, with a notice. `onOpen` runs only when Settings opens.
 */
export function useOpenSettings(): (options?: { event?: MouseEvent; onOpen?: () => void }) => void {
  const router = useRouter();
  const t = useTranslations("mail_p2_desk");
  const { offline } = useConnectionState();
  return useCallback(({ event, onOpen } = {}) => {
    // A new tab leaves this one alone.
    if (event && (event.metaKey || event.ctrlKey || event.shiftKey)) return;
    const open = () => {
      onOpen?.();
      if (!event || offline) router.push("/settings");
    };
    if (!offline) return open();
    event?.preventDefault();
    void pageLoads(withBasePath("/settings")).then((loads) => (loads ? open() : toast.info(t("action_offline"))));
  }, [offline, router, t]);
}
