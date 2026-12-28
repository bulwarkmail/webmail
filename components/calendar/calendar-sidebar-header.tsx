"use client";

import { useTranslations } from "next-intl";
import { SidebarHead } from "@/components/layout/sidebar/sidebar-head";
import { IconButton } from "@/components/ui/icon-button";
import { Plus } from "@/components/icons";

interface CalendarSidebarHeaderProps {
  onCreateEvent: () => void;
  /** The create button's name: what it makes in the current view. */
  createLabel?: string;
  /** Mark the button for the guided tour; off while the toolbar's own "+" is the visible one. */
  tourTarget?: boolean;
  /** The app's name, when it isn't the calendar (the Tasks app). */
  title?: string;
  /** Closes the drawer the sidebar is in, below the full desktop. */
  onClose?: () => void;
}

/** The head of the calendar's and the Tasks app's sidebar, with "+". */
export function CalendarSidebarHeader({ onCreateEvent, createLabel, tourTarget = true, title, onClose }: CalendarSidebarHeaderProps) {
  const t = useTranslations("calendar");
  return (
    <SidebarHead
      title={title ?? t("title")}
      onClose={onClose}
      action={(
        <IconButton label={createLabel ?? t("events.create")} onClick={onCreateEvent} data-tour={tourTarget ? "create-event-button" : undefined}>
          <Plus />
        </IconButton>
      )}
    />
  );
}
