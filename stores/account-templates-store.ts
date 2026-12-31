/**
 * Templates kept in a mail account rather than only in this browser
 * (JMAP metadata; lib/templates/metadata-templates.ts):
 *
 * - `personal`: this browser's copy of each signed-in account's own
 *   templates, by local account id. An account gets one the first time
 *   its Inbox metadata answers (lib/templates/account-template-sync.ts);
 *   until then, and on servers without metadata, its templates are the
 *   browser's own list in template-store, as they always were.
 * - `teams`: the templates of the group mailboxes each signed-in account
 *   is a member of, as last read. Not kept across reloads: the server
 *   copy is the only one.
 */

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { onSealedStorageBack } from '@/lib/app-lock/sealed-stores';
import type { EmailTemplate } from '@/lib/template-types';
import type { PersonalCopy } from '@/lib/templates/metadata-templates';
import { createListeners } from '@/lib/listeners';

/** Why a personal template could not go to the server and stays in this browser. */
export type LocalOnlyReason = 'too-large' | 'no-room';

export interface PersonalPartition extends PersonalCopy {
  /** Templates the server refused, with why. */
  localOnly: Record<string, LocalOnlyReason>;
  /** Tombstones the server's marker entry held after the last round. Others are still to be sent. */
  serverDeleted: Record<string, string>;
  /** The marker entry (`org.bulwarkmail.templates`) is on the server: the settings blob may drop its copy. */
  markerOnServer: boolean;
  /** Versions of the browser's own templates already merged in, so each is taken once. */
  fromBrowser: Record<string, string>;
}

export interface TeamTemplates {
  /** The group's JMAP account id in the session of the signed-in account. */
  accountId: string;
  /** The group's address, as Stalwart names the account. */
  name: string;
  templates: EmailTemplate[];
  /** The member may change the group Inbox's metadata (myRights.maySetMetadata). */
  mayWrite: boolean;
}

interface AccountTemplatesState {
  personal: Record<string, PersonalPartition>;
  /**
   * Without settings sync (Lite, sync off) the browser's list belongs to no
   * account: it goes into the first account whose metadata answers, this one.
   */
  browserListOwner: string | null;
  /** The active signed-in account, kept here by the sync driver for the settings bridge. */
  active: string | null;
  teams: Record<string, TeamTemplates[]>;
  setPersonal: (accountId: string, partition: PersonalPartition) => void;
  updatePersonal: (accountId: string, change: (partition: PersonalPartition) => PersonalPartition) => void;
  setTeams: (accountId: string, teams: TeamTemplates[]) => void;
  /**
   * At a sign-out (of `accountId`, or of everyone): keep only what exists
   * nowhere else, the templates the server never took and deletions it hasn't
   * heard of.
   */
  forgetServerCopies: (accountId?: string) => void;
  /** `from`'s templates go on under `to`, beside what that has (lib/offline/beside-store.ts). */
  moveTemplates: (from: string, to: string) => void;
  /** How many of them the server doesn't have. */
  unsentOf: (accountId: string) => number;
  /** The others go. */
  keepUnsentOf: (accountId: string) => void;
  /** At a device wipe (of `accountId`, or null for everyone): nothing stays. */
  forgetTemplates: (accountId: string | null) => void;
}

// How often an account's copy was let go. A sync round that was under way
// then has nothing to write back.
const letGo = new Map<string, number>();
let everyoneLetGo = 0;

export function templatesLetGo(accountId: string): number {
  return everyoneLetGo + (letGo.get(accountId) ?? 0);
}

function noteLetGo(accountId: string | null | undefined): void {
  if (accountId) letGo.set(accountId, (letGo.get(accountId) ?? 0) + 1);
  else everyoneLetGo += 1;
}

const without = <T>(record: Record<string, T>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));

export const emptyPartition = (): PersonalPartition => ({
  templates: [],
  deletedTemplateIds: {},
  serverVersions: {},
  localOnly: {},
  serverDeleted: {},
  markerOnServer: false,
  fromBrowser: {},
});

/** What a full sign-out keeps of a partition; null when everything is on the server. */
export function unsentPart(partition: PersonalPartition): PersonalPartition | null {
  const templates = partition.templates.filter((t) => partition.serverVersions[t.id] !== t.updatedAt);
  const deletedTemplateIds: Record<string, string> = {};
  for (const [id, at] of Object.entries(partition.deletedTemplateIds)) {
    if (partition.serverDeleted[id] !== at) deletedTemplateIds[id] = at;
  }
  if (templates.length === 0 && Object.keys(deletedTemplateIds).length === 0) return null;
  const localOnly: Record<string, LocalOnlyReason> = {};
  for (const t of templates) if (partition.localOnly[t.id]) localOnly[t.id] = partition.localOnly[t.id];
  return { ...emptyPartition(), templates, deletedTemplateIds, localOnly, fromBrowser: partition.fromBrowser };
}

export const useAccountTemplatesStore = create<AccountTemplatesState>()(
  persist(
    (set, get) => ({
      personal: {},
      browserListOwner: null,
      active: null,
      teams: {},
      setPersonal: (accountId, partition) => set((state) => ({ personal: { ...state.personal, [accountId]: partition } })),
      updatePersonal: (accountId, change) => set((state) => {
        const current = state.personal[accountId];
        if (!current) return state;
        return { personal: { ...state.personal, [accountId]: change(current) } };
      }),
      setTeams: (accountId, teams) => set((state) => ({ teams: { ...state.teams, [accountId]: teams } })),
      forgetServerCopies: (only) => {
        noteLetGo(only);
        // Nothing was ever kept: storage isn't written for it.
        if (Object.keys(get().personal).length === 0 && Object.keys(get().teams).length === 0) return;
        set((state) => {
          const personal: Record<string, PersonalPartition> = {};
          for (const [accountId, partition] of Object.entries(state.personal)) {
            const kept = !only || accountId === only ? unsentPart(partition) : partition;
            if (kept) personal[accountId] = kept;
          }
          return { personal, teams: only ? without(state.teams, only) : {} };
        });
      },
      moveTemplates: (from, to) => {
        noteLetGo(from);
        const { [from]: moved, ...personal } = get().personal;
        if (!moved) return;
        const there = personal[to];
        const kept = there?.templates.filter((template) => !moved.templates.some(({ id }) => id === template.id)) ?? [];
        personal[to] = there ? {
          ...there,
          templates: [...moved.templates, ...kept],
          deletedTemplateIds: { ...there.deletedTemplateIds, ...moved.deletedTemplateIds },
          serverVersions: { ...there.serverVersions, ...moved.serverVersions },
          localOnly: { ...there.localOnly, ...moved.localOnly },
        } : moved;
        set((state) => ({ personal, teams: without(state.teams, from) }));
      },
      unsentOf: (accountId) => (get().personal[accountId] ? unsentPart(get().personal[accountId])?.templates.length ?? 0 : 0),
      keepUnsentOf: (accountId) => set((state) => {
        const unsent = state.personal[accountId] ? unsentPart(state.personal[accountId]) : null;
        return { personal: { ...without(state.personal, accountId), ...(unsent && unsent.templates.length > 0 ? { [accountId]: unsent } : {}) } };
      }),
      forgetTemplates: (accountId) => {
        noteLetGo(accountId);
        // Whose the browser's own list is stays on record while others are
        // here, or the next account would take it for its own.
        set((state) => (accountId === null
          ? { personal: {}, teams: {}, browserListOwner: null }
          : { personal: without(state.personal, accountId), teams: without(state.teams, accountId) }));
      },
    }),
    {
      name: 'account-templates',
      version: 2,
      partialize: (state) => ({ personal: state.personal, browserListOwner: state.browserListOwner }),
      migrate: (persisted, version) => {
        const state = (persisted ?? {}) as { personal?: Record<string, Partial<PersonalPartition>>; browserListOwner?: string | null };
        if (version < 2) {
          const personal: Record<string, PersonalPartition> = {};
          for (const [id, partition] of Object.entries(state.personal ?? {})) personal[id] = { ...emptyPartition(), ...partition };
          return { personal, browserListOwner: state.browserListOwner ?? null } as unknown as AccountTemplatesState;
        }
        return state as unknown as AccountTemplatesState;
      },
    },
  ),
);

// A change made here (not one a sync wrote) asks for a sync. The sync
// module registers the listener, so this store doesn't import it.
const changeListeners = createListeners<[accountId: string]>();

export const onPersonalChange = changeListeners.subscribe;
export const notifyPersonalChange = changeListeners.notify;

// Every tab writes the whole state back on a change; pick up another tab's.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== 'account-templates' || event.storageArea !== window.localStorage) return;
    void useAccountTemplatesStore.persist.rehydrate();
  });
}

onSealedStorageBack(() => useAccountTemplatesStore.persist.rehydrate());
