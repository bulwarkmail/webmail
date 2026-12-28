import { useMemo } from 'react';
import { stripLocalAccountPrefix } from '@/lib/cross-account-ids';
import type { AddressBook, Calendar } from '@/lib/jmap/types';
import { useAccountStore } from './account-store';
import { useSettingsStore } from './settings-store';

type Collection = AddressBook | Calendar;
type Kind = 'book' | 'calendar';

export function writableCollection(item: Collection): boolean {
  const rights = item.myRights;
  if (!rights) return !item.isShared;
  return 'mayWrite' in rights ? rights.mayWrite : !!(rights.mayWriteAll || rights.mayWriteOwn);
}

// A shared collection's JMAP isDefault belongs to its owner. Keep the
// recipient's choice with their settings, scoped to the login and including
// the shared account prefix even when switching between single and Pro views.
export function rememberSharedDefault(kind: Kind, item: Collection) {
  const login = item.localAccountId ?? useAccountStore.getState().activeAccountId;
  const key = `${kind}:${login ?? ''}`;
  const { sharedCollectionDefaults, updateSetting } = useSettingsStore.getState();
  const next = { ...sharedCollectionDefaults };
  if (item.isShared) next[key] = stripLocalAccountPrefix(item.id, item.localAccountId);
  else if (next[key]) delete next[key];
  else return;
  updateSetting('sharedCollectionDefaults', next);
}

/** The shared calendar the user chose as `login`'s default, if it is among `items`. */
export function chosenSharedCalendar(items: Calendar[], login: string | null): Calendar | undefined {
  const choice = useSettingsStore.getState().sharedCollectionDefaults?.[`calendar:${login ?? ''}`];
  return choice === undefined ? undefined : items.find((item) => item.isShared
    && (item.localAccountId ?? login) === login
    && stripLocalAccountPrefix(item.id, item.localAccountId) === choice);
}

export function useCollectionDefaults<T extends Collection>(kind: Kind, items: T[] | undefined) {
  const active = useAccountStore((s) => s.activeAccountId);
  const choices = useSettingsStore((s) => s.sharedCollectionDefaults);
  return useMemo(() => {
    const defaults = new Map<string | null, T>();
    for (const item of items ?? []) {
      const login = item.localAccountId ?? active;
      if (!writableCollection(item)) continue;
      if (item.isShared) {
        if (choices?.[`${kind}:${login ?? ''}`] === stripLocalAccountPrefix(item.id, item.localAccountId)) {
          defaults.set(login, item);
        }
      } else if (item.isDefault && !defaults.has(login)) {
        defaults.set(login, item);
      }
    }
    return {
      current: defaults.get(active),
      isDefault: (item: T) => defaults.get(item.localAccountId ?? active)?.id === item.id,
    };
  }, [active, choices, items, kind]);
}
