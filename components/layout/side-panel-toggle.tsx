"use client";

import { useTranslations } from "next-intl";
import { create } from "zustand";
import { PanelRight } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { runLayoutCommand } from "@/lib/layout-commands";
import { cn } from "@/lib/cn";

/** What the side panel on screen says about itself, for the button that opens it. */
export const useSidePanelState = create<{ available: boolean; open: boolean }>(() => ({ available: false, open: false }));

/** Opens and closes the side panel (components/layout/mv-side-panel.tsx). Not there while the panel has nothing to show. */
export function SidePanelToggle({ className }: { className?: string }) {
  const t = useTranslations("sidebar");
  const { available, open } = useSidePanelState();
  if (!available) return null;
  return (
    <IconButton
      label={t("mv_side_panel")}
      aria-pressed={open}
      data-side-panel-toggle=""
      onClick={() => runLayoutCommand("side-panel")}
      className={cn("shrink-0 text-muted-foreground", open && "bg-muted text-foreground", className)}
    >
      <PanelRight className="rtl:-scale-x-100" />
    </IconButton>
  );
}
