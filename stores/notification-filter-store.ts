/**
 * The Inbox only and muted folders each login had the last time its own
 * settings were on screen in this browser. Its notifications go by them, also
 * while another login is active (stores/login-notification-filters.ts).
 *
 * The settings sync keeps them (startKeepingNotificationFilters). In browser
 * storage they are by the login's id, which is an address: they go when its
 * session ends, when it is removed or wiped (lib/login-leftovers.ts), and all
 * of them when everyone signs out (lib/sign-out-cleanup.ts).
 */

import { create, type StoreApi } from 'zustand';
import { storedAccounts } from '@/lib/auth/slot-sign-ins';
import { isRecord } from '@/lib/is-record';
import { normalizeNotificationMutes, type NotificationMutes } from '@/lib/notification-mutes';
import { sameJson } from '@/lib/same-json';
import { onFullSignOut } from '@/lib/sign-out-cleanup';
import { readStoredRecord, writeStoredRecord } from '@/lib/stored-record';
import { usePolicyStore } from './policy-store';
import type { SettingsState } from './settings-state';

export interface NotificationFilter {
  inboxOnly: boolean;
  mutes: NotificationMutes;
}

/** Login id (AccountEntry.id) -> its filter. */
type Filters = Record<string, NotificationFilter>;

/** The login whose settings are on screen, and which of them are known to be its own. */
export interface OwnSettings {
  login: string;
  isOwn: (key: 'pushNotifyInboxOnly' | 'notificationMutes') => boolean;
}

export const NOTIFICATION_FILTERS_KEY = 'login-notification-filters';

function toFilter(value: unknown): NotificationFilter | undefined {
  if (!isRecord(value) || typeof value.inboxOnly !== 'boolean') return undefined;
  return { inboxOnly: value.inboxOnly, mutes: normalizeNotificationMutes(value.mutes) };
}

// Read anew for every write, which changes one login's entry in it: what this
// tab holds of the others can be of a login another tab signed out since.
const stored = (): Filters => readStoredRecord(NOTIFICATION_FILTERS_KEY, toFilter);

export const useNotificationFilterStore = create<{ filters: Filters }>()(() => ({ filters: stored() }));

// What this tab kept last. While that is still what it shows, another tab
// may have kept a newer choice, and that one stays. Reset when the login
// leaves so signing back in without a server answer still records its filter.
let lastKept: [string, boolean | null, NotificationMutes | null] | null = null;

onFullSignOut(() => {
  lastKept = null;
  useNotificationFilterStore.setState({ filters: {} });
});

const without = (filters: Filters, login: string): Filters =>
  Object.fromEntries(Object.entries(filters).filter(([id]) => id !== login));

/** The login signed out, was removed or was wiped: nothing of it stays here. */
export function forgetNotificationFilter(login: string): void {
  if (lastKept?.[0] === login) lastKept = null;
  const { filters } = useNotificationFilterStore.getState();
  if (Object.hasOwn(filters, login)) useNotificationFilterStore.setState({ filters: without(filters, login) });
  const kept = stored();
  if (Object.hasOwn(kept, login)) writeStoredRecord(NOTIFICATION_FILTERS_KEY, without(kept, login));
}

function keepNotificationFilter(login: string, filter: NotificationFilter): void {
  const { filters } = useNotificationFilterStore.getState();
  if (!sameJson(filters[login], filter)) useNotificationFilterStore.setState({ filters: { ...filters, [login]: filter } });
  // Only next to the login's own entry in the stored list, so that it goes
  // with that one: another tab may have signed the login out, and an
  // impersonated mailbox is nobody's login here.
  if (!storedAccounts()?.some((account) => account.id === login && !account.awaitingSignIn && !account.impersonated)) return;
  const kept = stored();
  if (!sameJson(kept[login], filter)) writeStoredRecord(NOTIFICATION_FILTERS_KEY, { ...kept, [login]: filter });
}

// While the active login's own policy is on its way, a lock on either setting
// may be missing, or be the previous login's. The policy its last visit left
// here is its own.
function policySettled(): boolean {
  const { loaded, remembered, partial, fetching, subjectPending } = usePolicyStore.getState();
  return (loaded || remembered) && !(partial && fetching) && !subjectPending;
}

/**
 * From now on keeps the filter of the login whose own settings are on screen.
 * Started with the settings sync, once per page. Returns what the sync calls
 * after a login's settings load, with whether the server answered.
 */
export function startKeepingNotificationFilters(
  settings: Pick<StoreApi<SettingsState>, 'getState' | 'subscribe'>,
  onScreen: () => OwnSettings | null,
): (answered: boolean) => void {
  const keep = () => {
    const own = policySettled() ? onScreen() : null;
    if (!own) return;
    const { pushNotifyInboxOnly, notificationMutes } = settings.getState();
    const inboxOnly = own.isOwn('pushNotifyInboxOnly') ? pushNotifyInboxOnly : null;
    const mutes = own.isOwn('notificationMutes') ? notificationMutes : null;
    const now: [string, boolean | null, NotificationMutes | null] = [own.login, inboxOnly, mutes];
    // One of the two alone is its own while its copy can't be read: the other stays as it was.
    const known = useNotificationFilterStore.getState().filters[own.login];
    if ((inboxOnly === null && mutes === null) || (known && sameJson(lastKept, now))) return;
    lastKept = now;
    keepNotificationFilter(own.login, {
      inboxOnly: inboxOnly ?? known?.inboxOnly ?? pushNotifyInboxOnly,
      mutes: mutes ?? known?.mutes ?? notificationMutes,
    });
  };
  settings.subscribe((state, before) => {
    if (state.pushNotifyInboxOnly !== before.pushNotifyInboxOnly || state.notificationMutes !== before.notificationMutes) keep();
  });
  usePolicyStore.subscribe(keep);
  // What another tab kept or removed. No key: it cleared all of the storage.
  window.addEventListener('storage', (event) => {
    if (event.key === NOTIFICATION_FILTERS_KEY || event.key === null) useNotificationFilterStore.setState({ filters: stored() });
  });
  return (answered) => {
    if (answered) lastKept = null;
    keep();
  };
}
