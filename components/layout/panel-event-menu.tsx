"use client";

import { EventContextMenu } from "@/components/calendar/event-context-menu";
import { useCopyEvent } from "@/components/calendar/use-copy-event";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useMenuTarget } from "@/hooks/use-menu-target";
import type { CalendarEvent } from "@/lib/jmap/types";
import { openPanelEvent } from "@/lib/open-from-panel";

/** The event menu in the side panels: what works outside the calendar. Spread `event(…)` on each and draw `menu` once. */
export function usePanelEventMenu() {
  const { copyTitle, copyMeetingLink } = useCopyEvent();
  const menu = useContextMenu<CalendarEvent>();
  const event = useMenuTarget(menu);
  const data = menu.contextMenu.data;
  return {
    event,
    menu: data && (
      <EventContextMenu
        event={data}
        position={menu.contextMenu.position}
        isOpen={menu.contextMenu.isOpen}
        onClose={menu.closeContextMenu}
        menuRef={menu.menuRef}
        onOpen={() => openPanelEvent(data)}
        onCopyTitle={() => { void copyTitle(data); }}
        onCopyMeetingLink={() => { void copyMeetingLink(data); }}
      />
    ),
  };
}
