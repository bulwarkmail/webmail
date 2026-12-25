/**
 * Text that couldn't be saved, from a closing pop-out or a mail page that was
 * left. It waits here, kept over a reload, until the mail view can put it in
 * its "Continue draft" slot.
 */

import { readStoredList, writeStoredJson } from '@/lib/stored-record';
import type { ComposerDraftData } from '@/components/email/email-composer';
import { createListeners } from '../listeners';

const STORAGE_KEY = 'bulwark-rescued-drafts';

const listeners = createListeners();

const read = () => readStoredList(STORAGE_KEY, (_draft): _draft is ComposerDraftData => true, 'session');

/** Without storage it stays for as long as this page does, below. */
function write(list: ComposerDraftData[]): void {
  writeStoredJson(STORAGE_KEY, list.length > 0 ? list : null, 'session');
}

let memory: ComposerDraftData[] | null = null;

export function keepRescuedDraft(draft: ComposerDraftData): void {
  memory = [...(memory ?? read()), { ...draft, unsaved: true }];
  write(memory);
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

/** A wipe: the text of a message nobody could save goes too. */
export function clearRescuedDrafts(): void {
  memory = [];
  write([]);
}

/** Calls `listener` when a draft comes in. Returns the unsubscribe. */
export const onRescuedDraft = listeners.subscribe;
