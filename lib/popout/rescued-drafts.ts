/**
 * Text from a closing pop-out that couldn't be saved. It waits here, kept over
 * a reload, until the mail view can put it in its "Continue draft" slot.
 */

import type { ComposerDraftData } from '@/components/email/email-composer';
import { createListeners } from '../listeners';
import { writeStoredJson } from '../stored-record';

const STORAGE_KEY = 'bulwark-rescued-drafts';

const listeners = createListeners();

function read(): ComposerDraftData[] {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? (list as ComposerDraftData[]) : [];
  } catch {
    return [];
  }
}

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

/** The oldest waiting draft, taken off the list; null when there is none. */
export function takeRescuedDraft(): ComposerDraftData | null {
  const list = memory ?? read();
  if (list.length === 0) return null;
  const [first, ...rest] = list;
  memory = rest;
  write(rest);
  return first;
}

/** A wipe: the text of a message nobody could save goes too. */
export function clearRescuedDrafts(): void {
  memory = [];
  write([]);
}

/** Calls `listener` when a draft comes in. Returns the unsubscribe. */
export const onRescuedDraft = listeners.subscribe;
