"use client";

import { useMemo } from "react";
import { useLocale } from "next-intl";
import { labelsForLocale } from "@/lib/plugin-mailbox-labels";
import { usePluginStore } from "@/stores/plugin-store";
import { usePolicyStore } from "@/stores/policy-store";

export function useMailboxLabels() {
  const locale = useLocale();
  const plugins = usePluginStore(s => s.plugins);
  const allowed = usePolicyStore(s => s.isFeatureEnabled("pluginsEnabled"));
  return useMemo(() => labelsForLocale(allowed ? plugins : [], locale), [allowed, plugins, locale]);
}
