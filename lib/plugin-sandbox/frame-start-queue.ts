// When new plugin slot frames start. A frame's start (its document, the
// runtime and kit parsed, the plugin's bundle run, the first render) holds
// the main thread for 100 ms to 1 s, and frames share the page's thread. Ten
// of them started in the commit that drew a message used to take the thread
// while the message body rendered: on a phone the body took 3.4 s instead of
// 1.1 s.
//
// So a new frame doesn't start in the commit that adds its place. Its start
// waits until the page has painted and is idle (the body drawn), then frames
// start in the order of their places on the page, a few at a time: the next
// one when one of them is up, or after STEP_MS at the latest. A frame kept
// from before (frame-keeper.ts) is taken back at once and never waits here.
//
// Background work (frames started ahead of need) runs only when nothing else
// waits, one at a time.

import { pluginDeviceType, useUIStore } from '@/stores/ui-store';
import { slotSpec } from '@/lib/plugin-slot-catalog';

/** Frames starting at once. */
export const FRAMES_AT_ONCE = 3;
/** On a phone, where each start takes several times as long. */
export const FRAMES_AT_ONCE_PHONE = 2;
/**
 * Where the browser can't move a frame without reloading it (no
 * Element.moveBefore: Safari, Firefox before 144) no frame is kept or started
 * ahead of need, so every open starts all of the message's frames: twice as
 * many at once, so they are up no later than when they all started together.
 */
export const NO_KEEPING_FACTOR = 2;

function framesKept(): boolean {
  return typeof Element !== 'undefined' && typeof (Element.prototype as unknown as { moveBefore?: unknown }).moveBefore === 'function';
}
/** The next frame starts after this even when the earlier ones aren't up yet. */
export const STEP_MS = 1500;
/** Longest wait for an idle moment before frames start anyway. */
export const IDLE_TIMEOUT_MS = 300;

interface Job {
  /** The frame's place, for the order; none for background work. */
  el: Element | null;
  start: () => Promise<unknown> | void;
  background: boolean;
  /** Set while it runs: ends its turn. */
  finish?: () => void;
}

const waiting: Job[] = [];
let running = 0;
let scheduled = false;

function afterPaintAndIdle(fn: () => void): void {
  const idle = () => {
    const ric = (globalThis as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
    if (ric) ric(fn, { timeout: IDLE_TIMEOUT_MS });
    else setTimeout(fn, 0);
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(idle, 0));
  else setTimeout(idle, 0);
}

function schedule(): void {
  if (scheduled) return;
  scheduled = true;
  afterPaintAndIdle(() => {
    scheduled = false;
    pump();
  });
}

function byPlace(a: Job, b: Job): number {
  if (a.background !== b.background) return a.background ? 1 : -1;
  if (!a.el || !b.el || a.el === b.el) return 0;
  return a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
}

/** Background work waits this long after the user's last click or key: a message they open gets the thread. */
export const BACKGROUND_QUIET_MS = 2000;
let lastInput = -Infinity;
let inputWatched = false;
let quietTimer: ReturnType<typeof setTimeout> | null = null;

function watchInput(): void {
  if (inputWatched || typeof document === 'undefined') return;
  inputWatched = true;
  const note = () => { lastInput = Date.now(); };
  for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, note, { capture: true, passive: true });
}

function pump(): void {
  waiting.sort(byPlace);
  const limit = (pluginDeviceType(useUIStore.getState()) === 'mobile' ? FRAMES_AT_ONCE_PHONE : FRAMES_AT_ONCE)
    * (framesKept() ? 1 : NO_KEEPING_FACTOR);
  while (waiting.length > 0 && running < limit) {
    const job = waiting[0];
    // Background work waits for an empty queue and goes alone, and not
    // right after the user clicked or typed.
    if (job.background && running > 0) break;
    if (job.background) {
      const wait = lastInput + BACKGROUND_QUIET_MS - Date.now();
      if (wait > 0) {
        if (quietTimer === null) quietTimer = setTimeout(() => { quietTimer = null; schedule(); }, wait);
        break;
      }
    }
    waiting.shift();
    run(job);
  }
}

function run(job: Job): void {
  running++;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    running--;
    if (waiting.length > 0) schedule();
  };
  job.finish = finish;
  const timer = setTimeout(finish, STEP_MS);
  try {
    void Promise.resolve(job.start()).then(finish, finish);
  } catch {
    finish();
  }
}

function enqueue(job: Job): () => void {
  watchInput();
  waiting.push(job);
  schedule();
  // Taken back: out of the queue, or, once started, its turn ends (its place is gone).
  return () => {
    const i = waiting.indexOf(job);
    if (i >= 0) waiting.splice(i, 1);
    job.finish?.();
  };
}

/**
 * Start a frame for the place `el` once the page has painted and is idle, in
 * page order with the others waiting. `start` resolves when the frame is up.
 * Returns a function that takes the start back.
 */
export function queueFrameStart(el: Element, start: () => Promise<unknown> | void): () => void {
  return enqueue({ el, start, background: false });
}

/** Background work (a frame started ahead of need): only when no frame waits, one at a time. */
export function queueBackgroundStart(start: () => Promise<unknown> | void): () => void {
  return enqueue({ el: null, start, background: true });
}

/** How long a kept frame taken back waits at most for an idle moment before it draws. */
export const REUSE_IDLE_TIMEOUT_MS = 150;

/**
 * Run `fn` once the page has painted and is idle (at most
 * REUSE_IDLE_TIMEOUT_MS later): a kept frame taken back for a message draws
 * then, not while the message's body renders. Returns a cancel.
 */
export function afterPaint(fn: () => void): () => void {
  let cancelled = false;
  const run = () => { if (!cancelled) fn(); };
  const idle = () => {
    const ric = (globalThis as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
    if (ric) ric(run, { timeout: REUSE_IDLE_TIMEOUT_MS });
    else setTimeout(run, 0);
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(idle, 0));
  else setTimeout(idle, 0);
  return () => { cancelled = true; };
}

/**
 * Run `fn` right after the next paint, without waiting for an idle moment:
 * a kept frame taken back on a desktop draws one frame after the body
 * (the body's paint comes first, the frame's render no longer holds it).
 * Returns a cancel.
 */
export function afterNextPaint(fn: () => void): () => void {
  let cancelled = false;
  const run = () => { if (!cancelled) fn(); };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(run, 0));
  else setTimeout(run, 0);
  return () => { cancelled = true; };
}

/** Slots drawn around a message, an event, a contact or a file: their frames wait for the page around them. */
const AROUND_CONTENT = new Set(['reader', 'composer', 'calendar', 'contacts', 'files']);

/** Whether a slot's frame starts after the page around it has painted (else at once: a sidebar section, a top banner, a list header). */
export function waitsForPaint(slot: string): boolean {
  return AROUND_CONTENT.has(slotSpec(slot)?.area ?? '');
}

/** For tests: how many starts wait. */
export function waitingFrameStarts(): number {
  return waiting.length;
}
