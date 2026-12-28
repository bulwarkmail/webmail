/**
 * Text that couldn't be saved, from a closing pop-out or a mail page that was
 * left. It waits here, kept over a reload, until the mail view can put it in
 * its "Continue draft" slot.
 */

import { readStoredList, writeStoredJson } from '@/lib/stored-record';
import type { ComposerDraftData } from '@/components/email/email-composer';
import { readEvicted, SET_ASIDE_PREFIX } from '@/lib/offline/state';
import { createListeners } from '../listeners';

const STORAGE_KEY = 'bulwark-rescued-drafts';

const listeners = createListeners();

const read = () => readStoredList(STORAGE_KEY, (_draft): _draft is ComposerDraftData => true, 'session');

let memory: ComposerDraftData[] | null = null;
/** The one in the slot: not offered twice, but stored first in the list all the time, for a reload. */
let shown: ComposerDraftData | null = null;

/** Without storage it stays for as long as this page does, above. */
function write(list: ComposerDraftData[]): void {
  const stored = shown ? [shown, ...list] : list;
  writeStoredJson(STORAGE_KEY, stored.length > 0 ? stored : null, 'session');
}

/** Says which draft the "Continue draft" slot holds, null once it is opened, thrown away or gone. */
export function noteShownRescuedDraft(draft: ComposerDraftData | null): void {
  memory ??= read();
  if (shown === draft) return;
  shown = draft;
  write(memory);
}

/** The oldest waiting draft that is `wanted`, for the slot. Null when there is none, and while the slot has one. */
export function showRescuedDraft(wanted: (draft: ComposerDraftData) => boolean): ComposerDraftData | null {
  if (shown) return null;
  const list = memory ?? read();
  const draft = list.find(wanted);
  if (!draft) return null;
  memory = list.filter((other) => other !== draft);
  shown = draft;
  write(memory);
  return draft;
}

/** The slot goes with its page: its draft waits for the next one, first in line. */
export function returnShownRescuedDraft(): void {
  if (!shown) return;
  memory = [shown, ...(memory ?? read())];
  shown = null;
  write(memory);
}

export function keepRescuedDraft(draft: ComposerDraftData): void {
  if (draft === shown) returnShownRescuedDraft();
  else {
    memory = [...(memory ?? read()), { ...draft, unsaved: true }];
    write(memory);
  }
  listeners.notify();
}

/** The oldest waiting draft that is `wanted`, taken off the list; null when there is none. */
export function takeRescuedDraft(wanted: (draft: ComposerDraftData) => boolean = () => true): ComposerDraftData | null {
  const list = memory ?? read();
  const at = list.findIndex(wanted);
  if (at < 0) return null;
  memory = list.filter((_, i) => i !== at);
  write(memory);
  return list[at];
}

/** The logins a draft can be of: the one it was written in, and the one it was saved through. */
const isOf = (login: string) => (draft: ComposerDraftData) => draft.composerLogin === login || draft.draftLocalAccountId === login;

/** How many of a login's drafts wait here. */
export function rescuedDraftsOf(login: string): number {
  return [...(shown ? [shown] : []), ...(memory ?? read())].filter(isOf(login)).length;
}

function changeRescuedDrafts(login: string, change: (draft: ComposerDraftData) => ComposerDraftData | null): void {
  if (rescuedDraftsOf(login) === 0) return;
  returnShownRescuedDraft();
  memory = (memory ?? read()).flatMap((draft) => (isOf(login)(draft) ? change(draft) ?? [] : [draft]));
  write(memory);
}

/** A login's drafts go on as another's (lib/offline/beside-store.ts): under an id no login has, no page offers them. Null deletes them. */
export function moveRescuedDrafts(from: string, to: string | null): void {
  changeRescuedDrafts(from, (draft) => (to === null ? null : { ...draft, composerLogin: to, draftLocalAccountId: to }));
}

/** A wipe or a sign-out: the text of a message nobody could save goes too. `keepSetAside`: not what goes with a store that stays, one set aside or one that waits for a sign-in. */
export function clearRescuedDrafts({ keepSetAside = false } = {}): void {
  returnShownRescuedDraft();
  const waiting = readEvicted();
  memory = keepSetAside ? (memory ?? read()).filter(({ composerLogin }) => !!composerLogin && (composerLogin.startsWith(SET_ASIDE_PREFIX) || composerLogin in waiting)) : [];
  write(memory);
}

/** Calls `listener` when a draft comes in. Returns the unsubscribe. */
export const onRescuedDraft = listeners.subscribe;
