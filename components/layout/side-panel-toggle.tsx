"use client";

import { useTranslations } from "next-intl";
import { create } from "zustand";
import { PanelRight } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { runLayoutCommand } from "@/lib/layout-commands";
import { cn } from "@/lib/cn";

/** What the side panel says about itself, for the button that shows it. `shown`: its strip of icons is there, with or without a panel. */
export const useSidePanelState = create<{ available: boolean; shown: boolean; name: string }>(() => ({ available: false, shown: false, name: "" }));

/** Shows and hides the side panel with its strip (components/layout/mv-side-panel.tsx). Not there while the panel has nothing to show. `labelled`: with its name. */
export function SidePanelToggle({ className, labelled }: { className?: string; labelled?: boolean }) {
  const t = useTranslations("sidebar");
  const { available, shown, name } = useSidePanelState();
  if (!available) return null;
  return (
    <IconButton
      label={labelled ? name : t("mv_side_panel")}
      title={t("mv_side_panel")}
      aria-pressed={shown}
      data-side-panel-toggle=""
      onClick={() => runLayoutCommand("side-panel")}
      className={cn("shrink-0 text-muted-foreground hover:bg-pane-hover hover:text-foreground", shown && "bg-primary/10 text-primary hover:text-primary", className)}
    >
      <PanelRight />
      {labelled && <span className="truncate">{name}</span>}
    </IconButton>
  );
}
