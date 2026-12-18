"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { Palmtree, Loader2 } from "@/components/icons";
import { cn } from "@/lib/cn";
import { useShallow } from "zustand/react/shallow";
import { useAuthStore } from "@/stores/auth-store";
import { useVacationStore } from "@/stores/vacation-store";
import { useManagedAccountStore } from "@/stores/managed-account-store";
import { toast } from "@/stores/toast-store";
import { buildSettingsPath } from "@/lib/deep-links";

export function VacationBanner() {
  const t = useTranslations('sidebar');
  const tNotifications = useTranslations('notifications');
  const tFilters = useTranslations('settings.filters');
  const router = useRouter();
  const { isEnabled, isSupported, isSaving } = useVacationStore(useShallow((state) => ({
    isEnabled: state.isEnabled, isSupported: state.isSupported, isSaving: state.isSaving,
  })));
  // The store holds the reply of the account Settings last loaded it for.
  const managedAccountId = useManagedAccountStore((s) => s.managedAccountId);
  const client = useAuthStore((s) => s.client);
  const [turningOff, setTurningOff] = useState(false);

  if (!isSupported || !isEnabled) return null;

  // Like Gmail's "End now": off on the server, without opening Settings.
  const turnOff = async () => {
    if (!client || turningOff) return;
    setTurningOff(true);
    try {
      await useVacationStore.getState().updateVacationResponse(client, { isEnabled: false }, managedAccountId ?? undefined);
    } catch {
      toast.error(tNotifications('vacation_save_failed'));
    } finally {
      setTurningOff(false);
    }
  };

  return (
    <div
      className={cn(
        "flex items-center gap-2 w-full px-3 py-1.5 text-xs",
        "bg-amber-500/10 dark:bg-amber-400/10 text-amber-700 dark:text-amber-400",
      )}
    >
      <button
        type="button"
        onClick={() => router.push(buildSettingsPath('vacation'))}
        className="flex items-center gap-2 min-w-0 flex-1 py-0.5 text-start hover:underline"
      >
        <Palmtree className="w-3.5 h-3.5 flex-shrink-0" />
        <span className="truncate font-medium">{tFilters("vacation_active")}</span>
      </button>
      <button
        type="button"
        onClick={() => void turnOff()}
        disabled={turningOff || isSaving}
        className="inline-flex flex-shrink-0 items-center gap-1 px-2 py-0.5 rounded-sm font-medium hover:bg-amber-500/15 dark:hover:bg-amber-400/15 disabled:opacity-60 transition-colors"
      >
        {turningOff ? <Loader2 className="w-3 h-3 animate-spin" aria-hidden /> : null}
        {t("vacation_turn_off")}
      </button>
    </div>
  );
}
