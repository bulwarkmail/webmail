/**
 * Which Inbox only and muted folders each login's new-mail notifications go by,
 * on this device (#2559).
 *
 * Both are settings of the login: synced with its own server copy like the
 * rest, and on screen only while it is the active login. Its push
 * subscription, desktop notifications and in-app alerts follow them while
 * another login is active too, so the settings sync keeps what each login had
 * the last time its own settings were on screen
 * (stores/notification-filter-store.ts). A login has nothing there before
 * that, or while its server copy could not be read: its push subscription
 * keeps the filter it has (keepServerFilter in lib/web-push.ts), and this
 * device's own alerts go by alertFilterFor.
 */

import { getCachedConfig } from '@/hooks/use-config';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { EMPTY_NOTIFICATION_MUTES, type NotificationMutes } from '@/lib/notification-mutes';
import { useAccountStore } from './account-store';
import { useAuthStore } from './auth-store';
import { useNotificationFilterStore, type NotificationFilter } from './notification-filter-store';
import { useSettingsStore } from './settings-store';
import { readSettingsOwner, shownSettingsOwner } from './settings-owner';

const shownOwner = (): string | null => {
  const shown = shownSettingsOwner();
  return shown === undefined ? readSettingsOwner() : shown;
};

const DEFAULT_NOTIFICATION_FILTER: NotificationFilter = { inboxOnly: false, mutes: EMPTY_NOTIFICATION_MUTES };

function filterOnScreen(): NotificationFilter {
  const { pushNotifyInboxOnly, notificationMutes } = useSettingsStore.getState();
  return { inboxOnly: pushNotifyInboxOnly, mutes: notificationMutes };
}

/**
 * Whether the server keeps no settings copy of any login (settings sync off,
 * Bulwark Lite). The settings on screen are then the device's own, and every
 * login goes by them.
 */
function deviceWide(): boolean {
  const config = getCachedConfig();
  // Before the config is in: a tab that never synced shows no login's.
  return config ? !config.settingsSyncEnabled : shownOwner() === null;
}

const activeLogin = (): string | null => useAuthStore.getState?.()?.activeAccountId ?? null;

function filterOf(loginId: string | null, onScreen: NotificationFilter, known: Record<string, NotificationFilter>): NotificationFilter | null {
  if (deviceWide()) return onScreen;
  // No login to tell apart: what is on screen. With one active, mail of a
  // client that is gone meanwhile is not that one's.
  if (loginId === null) return activeLogin() === null ? onScreen : null;
  return known[loginId] ?? null;
}

/**
 * The filter new mail of this login goes by: its own settings, even while
 * another login is active. Null while this device knows none of its own.
 */
export function notificationFilterFor(loginId: string | null): NotificationFilter | null {
  return filterOf(loginId, filterOnScreen(), useNotificationFilterStore.getState().filters);
}

/**
 * The filter for the alerts this device raises itself, in the app and on the
 * desktop. Without one of its own, the active login goes by what is on
 * screen, unless that is still another login's; any other by the defaults.
 */
export function alertFilterFor(loginId: string | null): NotificationFilter {
  const own = notificationFilterFor(loginId);
  if (own) return own;
  const shown = shownOwner();
  const onScreen = loginId !== null && loginId === activeLogin() && (shown === null || shown === loginId);
  return onScreen ? filterOnScreen() : DEFAULT_NOTIFICATION_FILTER;
}

/** The login a client belongs to: the active one, or one connected in the background. */
export function loginIdOfClient(client: IJMAPClient): string | null {
  const auth = useAuthStore.getState?.();
  if (!auth) return null;
  if (client === auth.client) return auth.activeAccountId ?? null;
  for (const [loginId, other] of auth.getAllConnectedClients?.() ?? []) {
    if (other === client) return loginId;
  }
  return null;
}

/**
 * What a push subscription of this login is written with (enableWebPush). A
 * login without a filter here keeps the one its subscription has, and a new
 * subscription starts from the defaults.
 */
export function pushFilterFor(loginId: string | null): { inboxOnly: boolean; mutes?: NotificationMutes; keepServerFilter: boolean } {
  const filter = notificationFilterFor(loginId);
  return { inboxOnly: filter?.inboxOnly ?? false, mutes: filter?.mutes, keepServerFilter: !filter };
}

function loginIdsNow(active: string | null): string[] {
  const ids = new Set<string>();
  if (active) ids.add(active);
  for (const account of useAccountStore.getState?.().accounts ?? []) ids.add(account.id);
  for (const loginId of useAuthStore.getState?.().getAllConnectedClients?.().keys() ?? []) ids.add(loginId);
  return [...ids].sort();
}

/**
 * Every login's filter in one string, kept current, to tell when one of them
 * changed (notificationFiltersChanged). A switch to another login changes
 * none of them.
 */
export function useNotificationFiltersKey(): string {
  const inboxOnly = useSettingsStore((state) => state.pushNotifyInboxOnly);
  const mutes = useSettingsStore((state) => state.notificationMutes);
  const known = useNotificationFilterStore((state) => state.filters);
  const active = useAuthStore((state) => state.activeAccountId) ?? null;
  // The logins connected in the background are read anew when it changes.
  useAuthStore((state) => state.connectedAccountsRevision);
  const onScreen = { inboxOnly, mutes };
  return JSON.stringify(loginIdsNow(active).map((loginId) => [loginId, filterOf(loginId, onScreen, known)]));
}

/**
 * Whether a login that both keys name has another filter in the second. A
 * login that connects or goes changes nobody's.
 */
export function notificationFiltersChanged(before: string, after: string): boolean {
  const earlier = new Map(JSON.parse(before) as [string, NotificationFilter | null][]);
  return (JSON.parse(after) as [string, NotificationFilter | null][])
    .some(([loginId, filter]) => earlier.has(loginId) && JSON.stringify(earlier.get(loginId)) !== JSON.stringify(filter));
}
