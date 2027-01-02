/**
 * What is kept under an account's id outside its store. It moves along when the store is set aside
 * (offline-mode.ts), under an id no page asks for, and comes back with it. So nobody finds it while
 * it isn't known whose it is, and clearing it later takes nothing of whoever is signed in by then.
 * The drive on this computer stays: files-sync-host.tsx leaves an undecided account out.
 */

import { isRecord } from '@/lib/is-record';
import { KEYS_BY_LOGIN } from '@/lib/login-leftovers';
import { forgetMailTracesOf, writeMakingRoom } from '@/lib/mail-traces';
import { moveHeldAnswers } from '@/lib/outgoing/held-answers';
import { movePluginStorage } from '@/lib/plugin-sandbox/storage-scope';
import { keepRescuedDraft, moveRescuedDrafts, rescuedDraftsOf } from '@/lib/popout/rescued-drafts';
import { loginFingerprint } from '@/lib/pwa-notify/login-fingerprint';
import { takePendingReply } from '@/lib/pwa-notify/worker-state';
import { readStoredJson, readStoredRecord, writeStoredRecord } from '@/lib/stored-record';
import { useAccountStore } from '@/stores/account-store';
import type { CenterEntry } from '@/stores/notification-center-store';
import type { ProTab } from '@/stores/pro-tab-store';
import { forgetMailSnapshot, SET_ASIDE_PREFIX, STORAGE_FULL } from './state';

/** localStorage: the tabs and the bell's list of what was set aside, by its id. */
export const BESIDE_SET_ASIDE_KEY = 'bulwark-offline-set-aside-beside';

interface Beside {
  tabs?: ProTab[];
  bell?: CenterEntry[];
}

const readBeside = () => readStoredRecord<Beside>(BESIDE_SET_ASIDE_KEY, (value) => (isRecord(value) ? value as Beside : undefined));

const templatesStore = async () => (await import('@/stores/account-templates-store')).useAccountTemplatesStore;

/** Lists by login: an object of them, or entries that begin with it. False when the storage is too full for one. */
function moveLoginLists(from: string, to: string): boolean {
  let moved = true;
  for (const key of KEYS_BY_LOGIN) {
    const stored = readStoredJson<unknown>(key);
    if (Array.isArray(stored) && stored.some((entry) => Array.isArray(entry) && entry[0] === from)) {
      moved = writeMakingRoom(key, JSON.stringify(stored.map((entry) => (Array.isArray(entry) && entry[0] === from ? [to, ...entry.slice(1)] : entry)))) && moved;
    } else if (isRecord(stored) && from in stored) {
      const { [from]: list, ...others } = stored;
      moved = writeMakingRoom(key, JSON.stringify({ ...others, [to]: list })) && moved;
    }
  }
  return moved;
}

/** Whether there is anything a sign-in as somebody else would find. The other lists alone aren't worth a notice. */
export async function hasUnsentBeside(account: string): Promise<boolean> {
  return rescuedDraftsOf(account) > 0 || (await templatesStore()).getState().unsentOf(account) > 0;
}

/** All of it goes on under `to`: an account's under the id of what is set aside, or back. Throws when the storage is too full for that: what didn't fit is where it was. */
export async function moveBeside(from: string, to: string): Promise<void> {
  const away = to.startsWith(SET_ASIDE_PREFIX);
  moveRescuedDrafts(from, to);
  moveHeldAnswers(from, to);
  const moved = [movePluginStorage(from, to), moveLoginLists(from, to)];
  const templates = await templatesStore();
  // What moved is no longer this login's: from memory it would be written back.
  if (away) (await import('@/stores/shared-tags-store')).forgetTagsOf(from);
  // Another window may have moved them already.
  await templates.persist.rehydrate();
  try {
    templates.getState().moveTemplates(from, to);
  } catch {
    moved.push(false);
    await templates.persist.rehydrate();
  }
  const { useProTabStore } = await import('@/stores/pro-tab-store');
  const { useNotificationCenterStore } = await import('@/stores/notification-center-store');
  const all = readBeside();
  if (!away) {
    const { [from]: kept, ...others } = all;
    writeStoredRecord(BESIDE_SET_ASIDE_KEY, others);
    useProTabStore.getState().bringTabs(kept?.tabs ?? []);
    useNotificationCenterStore.getState().bring(kept?.bell ?? []);
    if (moved.includes(false)) throw new Error(STORAGE_FULL);
    return;
  }
  // Only copies of what the server has. They go now: later, they can be the next one's.
  forgetMailSnapshot(from);
  forgetMailTracesOf(from);
  // Typed on a notification, for a page that never took it.
  const others = useAccountStore.getState().accounts.filter((entry) => entry.id !== from);
  const reply = await takePendingReply({ leave: async (login) => (await Promise.all(others.map((entry) => loginFingerprint(entry.serverUrl, entry.username)))).includes(login) });
  if (reply) keepRescuedDraft({ to: '', cc: '', bcc: '', subject: '', body: reply, showCc: false, showBcc: false, selectedIdentityId: null, subAddressTag: '', mode: 'reply', draftId: null, composerLogin: to, draftLocalAccountId: to });
  const tabs = useProTabStore.getState().takeLoginTabs(from);
  const { entries: bell } = useNotificationCenterStore.getState();
  // Its lines name files and subjects, and no login.
  useNotificationCenterStore.getState().clear();
  // After a try that was cut short, some are there already.
  if (tabs.length + bell.length > 0) writeStoredRecord(BESIDE_SET_ASIDE_KEY, { ...all, [to]: { tabs: [...all[to]?.tabs ?? [], ...tabs], bell: [...all[to]?.bell ?? [], ...bell] } });
  if (moved.includes(false)) throw new Error(STORAGE_FULL);
}

/** What is left of it under the id of something set aside goes, but for what is `unsent`. */
export async function forgetBeside(id: string, { unsent = false } = {}): Promise<void> {
  const { [id]: _gone, ...others } = readBeside();
  writeStoredRecord(BESIDE_SET_ASIDE_KEY, others);
  const templates = (await templatesStore()).getState();
  if (unsent) templates.keepUnsentOf(id);
  else {
    templates.forgetTemplates(id);
    moveRescuedDrafts(id, null);
  }
}
