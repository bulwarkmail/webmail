"use client";

import { useAuthStore } from "@/stores/auth-store";
import { usePolicyStore } from "@/stores/policy-store";
import { useSettingsStore } from "@/stores/settings-store";

export interface BuiltInAppsShown {
  calendar: boolean;
  tasks: boolean;
  contacts: boolean;
}

/**
 * Which of the built-in apps besides Mail the app rail shows: the server
 * has them, the admin policy allows them and, for Tasks as their own app
 * (#1698), the user turned it on. Open at start (#2164) falls back to Mail
 * for an app that is not shown.
 */
export function useBuiltInAppsShown(): BuiltInAppsShown {
  const client = useAuthStore((s) => s.client);
  const supportsCalendar = client?.supportsCalendars?.() ?? false;
  const supportsContacts = client?.supportsContacts() ?? false;
  const contactsEnabled = usePolicyStore((s) => s.isFeatureEnabled('contactsEnabled'));
  const calendarEnabled = usePolicyStore((s) => s.isFeatureEnabled('calendarEnabled'));
  const tasksPolicyEnabled = usePolicyStore((s) => s.isFeatureEnabled('calendarTasksEnabled'));
  const enableCalendarTasks = useSettingsStore((s) => s.enableCalendarTasks);
  const showTasksApp = useSettingsStore((s) => s.showTasksApp);
  const calendar = supportsCalendar && calendarEnabled;
  return {
    calendar,
    tasks: calendar && tasksPolicyEnabled && enableCalendarTasks && showTasksApp,
    contacts: supportsContacts && contactsEnabled,
  };
}
