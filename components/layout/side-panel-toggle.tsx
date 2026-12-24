"use client";

import { useTranslations } from "next-intl";
import { create } from "zustand";
import { PanelRight } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { runLayoutCommand } from "@/lib/layout-commands";
import { cn } from "@/lib/cn";

/** What the side panel on screen says about itself, for the button that opens it. `view`: the name of the view it shows or opens on. */
export const useSidePanelState = create<{ available: boolean; open: boolean; view: string }>(() => ({ available: false, open: false, view: "" }));

/** Opens and closes the side panel (components/layout/mv-side-panel.tsx). Not there while the panel has nothing to show. `labelled`: with the word for the view it opens on. */
export function SidePanelToggle({ className, labelled }: { className?: string; labelled?: boolean }) {
  const t = useTranslations("sidebar");
  const { available, open, view } = useSidePanelState();
  if (!available) return null;
  return (
    <IconButton
      label={labelled ? view : t("mv_side_panel")}
      title={t("mv_side_panel")}
      aria-pressed={open}
      data-side-panel-toggle=""
      onClick={() => runLayoutCommand("side-panel")}
      className={cn("shrink-0 text-muted-foreground", open && "bg-muted text-foreground", className)}
    >
      <PanelRight />
      {labelled && <span className="truncate">{view}</span>}
    </IconButton>
  );
}
