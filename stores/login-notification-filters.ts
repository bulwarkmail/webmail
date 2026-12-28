/**
 * Which Inbox only and muted folders each login's new-mail notifications go by,
 * on this device (#2559).
 *
 * Both are settings of the login: synced with its own server copy like the
 * rest, and on screen only while it is the active login. Its push
 * subscription, desktop notifications and in-app alerts follow them while
 * another login is active too, so this keeps what each login had the last
 * time its own settings were on screen, with its own policy applied. A login
 * whose settings this device has not had on screen has nothing here: its push
 * subscription keeps the filter it has (keepServerFilter in lib/web-push.ts).
 */

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { getCachedConfig } from '@/hooks/use-config';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { EMPTY_NOTIFICATION_MUTES, normalizeNotificationMutes, type NotificationMutes } from '@/lib/notification-mutes';
import { useAccountStore } from './account-store';
import { useAuthStore } from './auth-store';
import { usePolicyStore } from './policy-store';
import { useSettingsStore } from './settings-store';
import { onSettingsLoadSettled, settingsLoadOutcome, shownSettingsOwner } from './settings-owner';

export interface NotificationFilter {
  inboxOnly: boolean;
  mutes: NotificationMutes;
}

/** The built-in defaults, for a login whose own settings this device has not had on screen. */
export const DEFAULT_NOTIFICATION_FILTER: NotificationFilter = { inboxOnly: false, mutes: EMPTY_NOTIFICATION_MUTES };

const STORAGE_KEY = 'login-notification-filters';

interface LoginNotificationFiltersState {
  /** Login id (AccountEntry.id) -> its filter. */
  filters: Record<string, NotificationFilter>;
}

function sanitizeFilters(value: unknown): Record<string, NotificationFilter> {
  const out: Record<string, NotificationFilter> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [loginId, raw] of Object.entries(value as Record<string, unknown>)) {
    if (loginId === '__proto__' || !raw || typeof raw !== 'object') continue;
    const { inboxOnly, mutes } = raw as { inboxOnly?: unknown; mutes?: unknown };
    if (typeof inboxOnly === 'boolean') out[loginId] = { inboxOnly, mutes: normalizeNotificationMutes(mutes) };
  }
  return out;
}

export const useLoginNotificationFilters = create<LoginNotificationFiltersState>()(
  persist(
    () => ({ filters: {} }),
    {
      name: STORAGE_KEY,
      partialize: (state) => ({ filters: state.filters }),
      merge: (persisted, current) => ({
        ...current,
        filters: sanitizeFilters((persisted as Partial<LoginNotificationFiltersState> | undefined)?.filters),
      }),
    },
  ),
);

function filterOnScreen(): NotificationFilter {
  const { pushNotifyInboxOnly, notificationMutes } = useSettingsStore.getState();
  return { inboxOnly: pushNotifyInboxOnly, mutes: notificationMutes };
}

// Until the active login's own policy is in, a lock on either may be missing,
// or be the previous login's.
function policySettled(): boolean {
  const policy = usePolicyStore.getState?.();
  return !!policy && policy.loaded && !policy.partial && policy.source !== 'fallback' && !policy.subjectPending;
}

/**
 * Whether the server keeps no settings copy per login (settings sync off,
 * Bulwark Lite). The settings on screen are then the device's own, and every
 * login goes by them.
 */
function deviceWide(): boolean {
  const config = getCachedConfig();
  // Before the config is in: a tab that never synced shows no login's.
  return config ? !config.settingsSyncEnabled : shownSettingsOwner() === null;
}

/**
 * Whether the settings on screen are this login's own: this tab shows its
 * copy, read in this page, it is the active login, and its own policy is in.
 * Until then, after a sign-out and when its copy could not be read, they are
 * nobody's. Another tab can name its own login in the browser's storage.
 */
function ownOnScreen(loginId: string): boolean {
  const outcome = settingsLoadOutcome(loginId);
  return shownSettingsOwner() === loginId
    && (useAuthStore.getState?.().activeAccountId ?? null) === loginId
    && (outcome === 'copy' || outcome === 'none')
    && policySettled();
}

function filterOf(loginId: string | null, onScreen: NotificationFilter, known: Record<string, NotificationFilter>): NotificationFilter | null {
  // No login to tell apart: what is on screen.
  if (loginId === null || deviceWide() || ownOnScreen(loginId)) return onScreen;
  return known[loginId] ?? null;
}

/**
 * The filter new mail of this login goes by: its own settings, even while
 * another login is active. Null while this device has not had them on screen.
 */
export function notificationFilterFor(loginId: string | null): NotificationFilter | null {
  return filterOf(loginId, filterOnScreen(), useLoginNotificationFilters.getState().filters);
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

/** notificationFilterFor the login of this client. */
export function notificationFilterForClient(client: IJMAPClient): NotificationFilter | null {
  return notificationFilterFor(loginIdOfClient(client));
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
  const known = useLoginNotificationFilters((state) => state.filters);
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

function keepActiveLoginsFilter(): void {
  const auth = useAuthStore.getState?.();
  const active = auth?.activeAccountId;
  // Only a login's own settings are kept. The device's own are every login's anyway.
  if (!auth?.isAuthenticated || !auth.client || !active || deviceWide() || !ownOnScreen(active)) return;
  const filter = filterOnScreen();
  const { filters } = useLoginNotificationFilters.getState();
  if (JSON.stringify(filters[active]) === JSON.stringify(filter)) return;
  useLoginNotificationFilters.setState({ filters: { ...filters, [active]: filter } });
}

function forgetLogins(loginIds: readonly string[]): void {
  const { filters } = useLoginNotificationFilters.getState();
  if (!loginIds.some((loginId) => Object.hasOwn(filters, loginId))) return;
  const gone = new Set(loginIds);
  useLoginNotificationFilters.setState({ filters: Object.fromEntries(Object.entries(filters).filter(([loginId]) => !gone.has(loginId))) });
}

let keeping = false;

/**
 * From now on keeps the active login's filter here whenever its own settings
 * are on screen, and drops a login's filter when the login is removed. Once
 * per page.
 */
export function startKeepingNotificationFilters(): void {
  if (keeping || typeof window === 'undefined') return;
  keeping = true;
  useSettingsStore.subscribe?.((state, before) => {
    if (state.pushNotifyInboxOnly !== before.pushNotifyInboxOnly || state.notificationMutes !== before.notificationMutes) keepActiveLoginsFilter();
  });
  usePolicyStore.subscribe?.(() => keepActiveLoginsFilter());
  useAuthStore.subscribe?.((state, before) => {
    if (state.activeAccountId !== before.activeAccountId || state.client !== before.client || state.isAuthenticated !== before.isAuthenticated) keepActiveLoginsFilter();
  });
  // A load names whose settings these are before it puts them in.
  onSettingsLoadSettled(() => keepActiveLoginsFilter());
  // A login removed in this tab. Its list may lack one another tab added
  // since, so only the logins it held before count.
  useAccountStore.subscribe?.((state, before) => {
    if (state.accounts === before.accounts) return;
    const now = new Set(state.accounts.map((account) => account.id));
    forgetLogins(before.accounts.map((account) => account.id).filter((loginId) => !now.has(loginId)));
  });
  // What another tab kept.
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY) void useLoginNotificationFilters.persist.rehydrate();
  });
  keepActiveLoginsFilter();
}
