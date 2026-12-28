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

/** Long enough for the pages of one browser to answer each other. */
const ANSWER_MS = 200;

/**
 * The same without locks, for what must never be open twice: asks the other pages whether
 * one of them has `name`. Of two that ask at once, the lower id gets it.
 */
export function claimByAsking(name: string, waitMs = CLAIM_WAIT_MS): ReturnType<typeof claimForWindow> {
  if (typeof BroadcastChannel === 'undefined') return { claimed: Promise.resolve(true), release: () => {} };
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const channel = new BroadcastChannel('bulwark:claims');
  const deadline = Date.now() + waitMs;
  let holds = false;
  let taken = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  channel.onmessage = ({ data }: MessageEvent<{ name?: string; from?: string; to?: string } | null>) => {
    if (data?.name !== name || !data.from) return;
    if (data.to === id) taken = true;
    else if (!data.to && (holds || id < data.from)) channel.postMessage({ name, from: id, to: data.from });
  };
  const release = () => {
    clearTimeout(timer);
    channel.close();
  };
  const claimed = new Promise<boolean>((resolve) => {
    const ask = () => {
      taken = false;
      channel.postMessage({ name, from: id });
      timer = setTimeout(() => {
        holds = !taken;
        if (holds) resolve(true);
        else if (Date.now() < deadline) ask();
        else {
          release();
          resolve(false);
        }
      }, ANSWER_MS);
    };
    ask();
  });
  return { claimed, release };
}
