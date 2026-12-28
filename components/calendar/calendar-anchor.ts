import type { PopoverAnchorRect } from "@/components/ui/anchored-popover";

/**
 * Where an event or a task is drawn on screen, for what opens beside it. Null when it
 * isn't: in another month, scrolled away, or in a tab behind another.
 */
export function calendarItemRect(id: string): DOMRect | null {
  const key = CSS.escape(id);
  for (const el of document.querySelectorAll<HTMLElement>(`[data-event-id="${key}"], [data-calendar-task="${key}"], [data-task-id="${key}"]`)) {
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0
      && rect.top < window.innerHeight && rect.left < window.innerWidth) return rect;
  }
  return null;
}

/** The event's card takes the same rectangle a popover does. */
export const asCardAnchor = (rect: PopoverAnchorRect): DOMRect => rect as DOMRect;
