"use client";

import { useEffect } from "react";
import { useTranslations } from "next-intl";
import { onNotTold } from "@/lib/jmap/not-told";
import { toast } from "@/stores/toast-store";

/** Says after a change to a meeting who didn't hear of it, and why. */
export function useNotToldNotices(): void {
  const t = useTranslations("calendar.notifications");
  useEffect(() => onNotTold((reason) => { toast.warning(t("not_told"), reason.charAt(0).toUpperCase() + reason.slice(1)); }), [t]);
}
