"use client";

import { useEffect } from "react";
import { useTranslations } from "next-intl";
import { useTellingReason } from "@/hooks/use-telling-reason";
import { onNotTold } from "@/lib/jmap/not-told";
import { toast } from "@/stores/toast-store";

/** Says after a change to a meeting who didn't hear of it, and why. */
export function useNotToldNotices(): void {
  const t = useTranslations("calendar.notifications");
  const say = useTellingReason();
  useEffect(() => onNotTold((reasons) => {
    toast.warning(t("not_told"), reasons.map((reason) => say(reason, true)).join(" "));
  }), [t, say]);
}
