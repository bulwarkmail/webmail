import type { OpenDraft } from '@/lib/desktop/window-restore';

/**
 * One composer per draft, over all windows of this browser. The list of open tabs is stored
 * for the next start, and a second window (a duplicated browser tab, another window of the
 * desktop app) reads the same one; and a draft can be opened from the list of two windows.
 * Two composers on one draft would replace each other's version of it. A Web Lock says who
 * has it, and goes by itself with the page that held it.
 */

/** Whether this browser can tell windows apart. A plain http address has no locks. */
export function canClaim(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.locks?.request;
}

// Without the owner: it is only named once the draft was saved here (ComposerDraftData.draftAccountId).
const draftLock = ({ draftId, localAccountId }: OpenDraft) => `bulwark-draft:${localAccountId ?? ''}:${draftId}`;

/** Asks for `draft` before a composer opens on it. */
export function claimDraft(draft: OpenDraft): ReturnType<typeof claimForWindow> {
  return claimForWindow(draftLock(draft));
}

/** An open composer holds the draft it is on: after whoever has it now, until the returned function is called. */
export function holdDraft(draft: OpenDraft): () => void {
  return claimForWindow(draftLock(draft), Infinity).release;
}

/** Less than a person notices, more than a page needs to let go of its locks on a reload. */
const CLAIM_WAIT_MS = 1500;

/**
 * Takes `name` for this window until `release`. False when another window has it. True
 * where the browser has no locks (a plain http address), as nothing there can tell.
 */
export function claimForWindow(name: string, waitMs = CLAIM_WAIT_MS): { claimed: Promise<boolean>; release: () => void } {
  if (!canClaim()) return { claimed: Promise.resolve(true), release: () => {} };
  const { locks } = navigator;
  let letGo: () => void = () => {};
  const held = new Promise<void>((resolve) => { letGo = resolve; });
  const giveUp = new AbortController();
  const claimed = new Promise<boolean>((resolve) => {
    const timer = Number.isFinite(waitMs) ? setTimeout(() => giveUp.abort(), waitMs) : undefined;
    locks.request(name, { signal: giveUp.signal }, () => {
      clearTimeout(timer);
      resolve(true);
      return held;
    }).catch(() => {
      clearTimeout(timer);
      resolve(false);
    });
  });
  return { claimed, release: () => { giveUp.abort(); letGo(); } };
}
