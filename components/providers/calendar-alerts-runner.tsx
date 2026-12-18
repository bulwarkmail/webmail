"use client";

import { MissedRemindersDialog } from '@/components/calendar/missed-reminders-dialog';
import { useCalendarAlerts } from '@/hooks/use-calendar-alerts';
import { useStoreReminders } from '@/hooks/use-store-reminders';
import { useICalSubscriptionRefresh } from '@/hooks/use-ical-subscription-refresh';

/** Deferred calendar alert listeners and missed-reminders dialog loaded after initial paint. */
export function CalendarAlertsRunner() {
  useCalendarAlerts();
  useStoreReminders();
  useICalSubscriptionRefresh();
  return <MissedRemindersDialog />;
}
