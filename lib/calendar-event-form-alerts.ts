import type { CalendarEvent, CalendarEventAlert } from "@/lib/jmap/types";
import {
  alertRowToOffset,
  describeAlert,
  newAlertRow,
  withOwnAlertIds,
  type AlertAction,
  type AlertRow as EditableAlertRow,
  type AlertUnit,
} from "@/lib/calendar-alerts";

/**
 * An editor row, with the event alert it was read from: a row left as it was
 * keeps that alert, under its id.
 */
export interface AlertRow extends EditableAlertRow {
  source?: { alertId: string; value: number; unit: AlertUnit; action: AlertAction };
}

/**
 * The editor rows for an event's alerts, and the alerts the rows cannot
 * show (absolute triggers, offsets after the start or relative to the end),
 * which a save keeps as they are.
 */
export function alertRowsOf(alerts: CalendarEvent["alerts"] | undefined): {
  rows: AlertRow[];
  preserved: Record<string, CalendarEventAlert>;
} {
  const rows: AlertRow[] = [];
  const preserved: Record<string, CalendarEventAlert> = {};
  for (const [id, alert] of Object.entries(alerts ?? {})) {
    const row = describeAlert(alert);
    if (!row) {
      preserved[id] = alert;
      continue;
    }
    rows.push({ ...newAlertRow(row.value, row.unit, row.action), source: { alertId: id, ...row } });
  }
  return { rows, preserved };
}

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
