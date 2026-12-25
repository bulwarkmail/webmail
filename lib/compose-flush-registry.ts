/**
 * Composers that hold text the server may not have yet. An automatic
 * sign-out (the organisation's idle timeout or maximum session length) saves
 * them as drafts before the credentials go: each open composer registers a
 * `flush` that runs its own draft save, and the host of a minimised composer
 * (its state lives only in the host's memory) registers one that reopens it
 * so the composer can save itself.
 *
 * A flush that hangs must not keep the user signed in, so flushComposers
 * waits at most `timeoutMs` for all of them together.
 */

import type { ComposerDraftData } from '@/components/email/email-composer';
import { getDesktopBridge } from '@/lib/desktop/bridge';
import type { OpenDraft } from '@/lib/desktop/window-restore';

export type ComposeFlush = () => Promise<void>;

const openedListeners = new Set<() => void>();

/** A composer is open in this window. */
export function composerIsOpen(): boolean {
  return flushes.size > 0;
}

/** Calls `listener` as a composer opens. Returns the unsubscribe. */
export function onComposerOpened(listener: () => void): () => void {
  openedListeners.add(listener);
  return () => {
    openedListeners.delete(listener);
  };
}

/** Less than the desktop shell waits for a closing window. */
const DESKTOP_FLUSH_MS = 3000;

let nextId = 1;
const flushes = new Map<number, ComposeFlush>();
/** Documents open in an editor. They are saved with the messages, but no composer is open for them. */
const documents = new Map<number, { name: () => string; flush: ComposeFlush }>();
const waiters = new Set<(flush: ComposeFlush) => void>();

let stopDesktopFlush: (() => void) | null = null;

/**
 * In the desktop app, closing a window or quitting saves the open drafts first. The
 * shell only waits while a composer is here, so a window without one closes at once.
 */
function syncDesktopFlush(): void {
  if (flushes.size + documents.size === 0) {
    stopDesktopFlush?.();
    stopDesktopFlush = null;
    return;
  }
  if (stopDesktopFlush) return;
  const lifecycle = getDesktopBridge()?.lifecycle;
  if (lifecycle) stopDesktopFlush = lifecycle.onFlushRequest(() => flushComposers(DESKTOP_FLUSH_MS));
}

/** Register a composer's flush; returns the unregister function. */
export function registerComposeFlush(flush: ComposeFlush): () => void {
  const id = nextId++;
  flushes.set(id, flush);
  for (const waiter of [...waiters]) waiter(flush);
  syncDesktopFlush();
  for (const listener of [...openedListeners]) listener();
  return () => {
    flushes.delete(id);
    syncDesktopFlush();
  };
}

/** Register an open document's save, which throws when the editor doesn't confirm it. */
export function registerDocumentFlush(name: () => string, flush: ComposeFlush): () => void {
  const id = nextId++;
  documents.set(id, { name, flush });
  syncDesktopFlush();
  return () => {
    documents.delete(id);
    syncDesktopFlush();
  };
}

/** Whether something here may have to save: a message or a document. */
export function hasOpenWork(): boolean {
  return flushes.size + documents.size > 0;
}

/**
 * The flush of the next composer to register, or null after `timeoutMs`.
 * A minimised composer's host reopens it and waits for it here.
 */
export function waitForComposeFlush(timeoutMs: number): Promise<ComposeFlush | null> {
  return new Promise((resolve) => {
    const waiter = (flush: ComposeFlush) => {
      clearTimeout(timer);
      waiters.delete(waiter);
      resolve(flush);
    };
    const timer = setTimeout(() => {
      waiters.delete(waiter);
      resolve(null);
    }, timeoutMs);
    waiters.add(waiter);
  });
}

export interface FlushResult {
  /** Flushes that were registered when the sign-out started. */
  total: number;
  /** Flushes that finished (or failed) in time. */
  settled: number;
  /** Flushes that reported a save the server didn't take (threw). */
  failed: number;
  timedOut: boolean;
  /** The documents among those that failed or took too long, by name: one entry each, so a name can repeat. */
  documents?: string[];
}

/**
 * Run every registered flush and wait for them, but no longer than `timeoutMs`. Documents
 * can stay out of it where the page goes on: their frames live through a change of layout.
 */
export async function flushComposers(timeoutMs: number, { keepDocuments = false } = {}): Promise<FlushResult> {
  const unconfirmed = new Map<number, string>();
  const pending = [
    ...flushes.values(),
    ...(keepDocuments ? [] : [...documents]).map(([id, { name, flush }]) => async () => {
      unconfirmed.set(id, name());
      await flush();
      unconfirmed.delete(id);
    }),
  ];
  if (pending.length === 0) return { total: 0, settled: 0, failed: 0, timedOut: false };
  let settled = 0;
  let failed = 0;
  const all = Promise.all(pending.map(async (flush) => {
    try {
      await flush();
    } catch {
      // The sign-out goes on; the login page says a draft wasn't saved.
      failed += 1;
    }
    settled += 1;
  }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = await Promise.race([
    all.then(() => false),
    new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(true), timeoutMs); }),
  ]);
  clearTimeout(timer);
  return { total: pending.length, settled, failed, timedOut, ...(unconfirmed.size > 0 ? { documents: [...unconfirmed.values()] } : {}) };
}

/** What an open composer holds, for the app lock: where its text is, and the text if it's nowhere else. */
export interface ComposeSnapshot {
  /** In its own window, whose address has to say what comes back after the lock. */
  ownWindow: boolean;
  /** The composer's state, when it has anything worth keeping. */
  state(): ComposerDraftData | null;
  /** The saved draft it's on. */
  draft(): OpenDraft | null;
}

const snapshots = new Map<number, ComposeSnapshot>();

export function registerComposeSnapshot(snapshot: ComposeSnapshot): () => void {
  const id = nextId++;
  snapshots.set(id, snapshot);
  return () => {
    snapshots.delete(id);
  };
}

export function composeSnapshots(): ComposeSnapshot[] {
  return [...snapshots.values()];
}

/** Test helper: forget every registration. */
export function resetComposeFlushRegistry(): void {
  flushes.clear();
  documents.clear();
  waiters.clear();
  snapshots.clear();
}
