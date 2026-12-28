import type { CalendarEvent, CalendarEventAlert } from "@/lib/jmap/types";
import { alertRowToOffset, withOwnAlertIds, type AlertRow } from "@/lib/calendar-alerts";

/**
 * What a save sends for the alerts the user set themselves: nothing when
 * they are as the event had them. Rows the user left alone keep their alert
 * as it was, under its id; new and changed rows become new alerts.
 *
 * On an event that used its calendar's default alerts, setting them turns
 * the defaults off: while `useDefaultAlerts` is on, Stalwart 1.0 fills the
 * defaults into `alerts` and shows those instead of the event's own, so a
 * change would not stick. The alerts then get ids of their own
 * (withOwnAlertIds), away from the event's and the calendar's default ids
 * (`reservedIds`). 0.16 stores the alerts either way.
 */
export function buildAlertsPatch(
  event: Pick<CalendarEvent, "alerts" | "useDefaultAlerts"> | null | undefined,
  rows: AlertRow[],
  preserved: Record<string, CalendarEventAlert>,
  reservedIds: Iterable<string> = [],
): Partial<Pick<CalendarEvent, "alerts" | "useDefaultAlerts">> {
  const original = event?.alerts ?? {};
  const kept: Record<string, CalendarEventAlert> = { ...preserved };
  const added: CalendarEventAlert[] = [];
  for (const row of rows) {
    const offset = alertRowToOffset(row);
    if (offset === null) continue;
    const { source } = row;
    if (source && row.value === source.value && row.unit === source.unit && row.action === source.action
      && original[source.alertId]) {
      kept[source.alertId] = original[source.alertId];
      continue;
    }
    added.push({
      "@type": "Alert",
      trigger: { "@type": "OffsetTrigger", offset, relativeTo: "start" },
      action: row.action,
      acknowledged: null,
      relatedTo: null,
    });
  }

  // A new event, or one that leaves its calendar's defaults, says so.
  const leavesDefaults = !event || !!event.useDefaultAlerts;
  const keptAll = Object.keys(original).every((id) => id in kept);
  if (!leavesDefaults && added.length === 0 && keptAll) return {};

  const taken = [...Object.keys(original), ...reservedIds];
  const alerts = event?.useDefaultAlerts
    ? withOwnAlertIds([...Object.values(kept), ...added], taken)
    : { ...kept, ...withOwnAlertIds(added, taken) };
  const patch: Partial<Pick<CalendarEvent, "alerts" | "useDefaultAlerts">> = {};
  if (leavesDefaults) patch.useDefaultAlerts = false;
  // A new event without alerts sends none.
  if (Object.keys(alerts).length > 0) patch.alerts = alerts;
  else if (event) patch.alerts = null;
  return patch;
}
