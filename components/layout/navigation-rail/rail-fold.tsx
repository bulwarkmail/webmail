"use client";

import { useTranslations } from "next-intl";
import { PanelLeftClose, PanelLeftOpen } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { usePolicyStore } from "@/stores/policy-store";
import { useSettingsStore } from "@/stores/settings-store";
import { cn } from "@/lib/cn";

/** Folds the rail away or brings it back; the focus goes to the button that undoes it. */
function setRailFolded(folded: boolean): void {
  useSettingsStore.getState().updateSetting("railFolded", folded);
  requestAnimationFrame(() => document.querySelector<HTMLElement>(folded ? "[data-rail-unfold]" : "[data-rail-fold]")?.focus());
}

/** In the rail's footer. Only while a theme lays out the window: without one nothing else turns the rail off. */
export function RailFoldButton() {
  const t = useTranslations("shell_bars");
  const offered = useSettingsStore((s) => s.themeLayerId !== null);
  const locked = usePolicyStore((s) => s.isSettingLocked("railFolded"));
  if (!offered || locked) return null;
  return (
    <IconButton label={t("hide_rail")} data-rail-fold="" onClick={() => setRailFolded(true)} className="h-9 w-9 text-muted-foreground">
      <PanelLeftClose className="rtl:-scale-x-100" />
    </IconButton>
  );
}

/** Where the folded rail comes back from: the status bar, else the bar above the tabs, else the tab strip. */
export function RailUnfoldButton({ className }: { className?: string }) {
  const t = useTranslations("shell_bars");
  const folded = useSettingsStore((s) => s.railFolded);
  const locked = usePolicyStore((s) => s.isSettingLocked("railFolded"));
  if (!folded || locked) return null;
  return (
    <IconButton label={t("show_rail")} data-rail-unfold="" onClick={() => setRailFolded(false)} className={cn("shrink-0 text-muted-foreground", className)}>
      <PanelLeftOpen className="rtl:-scale-x-100" />
    </IconButton>
  );
}
