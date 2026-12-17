/**
 * New plugin slot frames start after the page around them has painted, in
 * the order of their places, a few at a time, so they don't hold the main
 * thread while a message body renders.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { FRAMES_AT_ONCE, NO_KEEPING_FACTOR, queueBackgroundStart, queueFrameStart, waitingFrameStarts } from '../plugin-sandbox/frame-start-queue';

// A browser that keeps frames (Element.moveBefore); jsdom has none.
type WithMove = { moveBefore?: (node: Node, child: Node | null) => void };
const proto = Element.prototype as unknown as WithMove;
beforeEach(() => { proto.moveBefore = function (this: Element, node: Node, child: Node | null) { this.insertBefore(node, child); }; });
afterEach(() => { delete proto.moveBefore; });

const places: HTMLElement[] = [];
function place(): HTMLElement {
  const el = document.createElement('div');
  document.body.appendChild(el);
  places.push(el);
  return el;
}
const cancels: Array<() => void> = [];
afterEach(() => {
  for (const c of cancels.splice(0)) c();
  for (const el of places.splice(0)) el.remove();
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

describe('starting plugin slot frames', () => {
  it('waits for the page to paint before a frame starts', async () => {
    const start = vi.fn();
    cancels.push(queueFrameStart(place(), start));
    // Not in the task that added the place (the commit that draws the body).
    await Promise.resolve();
    expect(start).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(start).toHaveBeenCalled());
  });

  it('starts frames in the order of their places on the page', async () => {
    const order: string[] = [];
    const lower = place();
    const upper = document.createElement('div');
    document.body.insertBefore(upper, lower);
    places.push(upper);
    cancels.push(queueFrameStart(lower, () => { order.push('lower'); }));
    cancels.push(queueFrameStart(upper, () => { order.push('upper'); }));
    await vi.waitFor(() => expect(order).toHaveLength(2));
    expect(order).toEqual(['upper', 'lower']);
  });

  it(`starts ${FRAMES_AT_ONCE} at once, and the next when one is up`, async () => {
    const ups = Array.from({ length: FRAMES_AT_ONCE + 1 }, () => deferred());
    const started: number[] = [];
    ups.forEach((d, i) => cancels.push(queueFrameStart(place(), () => { started.push(i); return d.promise; })));
    await vi.waitFor(() => expect(started).toHaveLength(FRAMES_AT_ONCE));
    await new Promise((r) => setTimeout(r, 50));
    expect(started).toHaveLength(FRAMES_AT_ONCE);
    ups[0].resolve();
    await vi.waitFor(() => expect(started).toHaveLength(FRAMES_AT_ONCE + 1));
  });

  // Without moveBefore every open starts all of the message's frames, as before the queue.
  it(`starts ${FRAMES_AT_ONCE * NO_KEEPING_FACTOR} at once where the browser can't keep frames`, async () => {
    delete proto.moveBefore;
    const ups = Array.from({ length: FRAMES_AT_ONCE * NO_KEEPING_FACTOR + 1 }, () => deferred());
    const started: number[] = [];
    ups.forEach((d, i) => cancels.push(queueFrameStart(place(), () => { started.push(i); return d.promise; })));
    await vi.waitFor(() => expect(started).toHaveLength(FRAMES_AT_ONCE * NO_KEEPING_FACTOR));
    await new Promise((r) => setTimeout(r, 50));
    expect(started).toHaveLength(FRAMES_AT_ONCE * NO_KEEPING_FACTOR);
    for (const d of ups) d.resolve();
  });

  it('never starts a frame whose place went before its turn, and frees the turn of one that did', async () => {
    const ups = Array.from({ length: FRAMES_AT_ONCE }, () => deferred());
    const started: number[] = [];
    const own = ups.map((d, i) => queueFrameStart(place(), () => { started.push(i); return d.promise; }));
    cancels.push(...own);
    const late = vi.fn();
    const cancelLate = queueFrameStart(place(), late);
    const last = vi.fn();
    cancels.push(queueFrameStart(place(), last));
    cancelLate();
    await vi.waitFor(() => expect(started).toHaveLength(FRAMES_AT_ONCE));
    // A started frame whose place is gone frees its turn.
    own[0]();
    await vi.waitFor(() => expect(last).toHaveBeenCalled());
    expect(late).not.toHaveBeenCalled();
    expect(waitingFrameStarts()).toBe(0);
  });

  it('runs background work only when no frame waits', async () => {
    const up = deferred();
    const order: string[] = [];
    cancels.push(queueBackgroundStart(() => { order.push('background'); }));
    cancels.push(queueFrameStart(place(), () => { order.push('frame'); return up.promise; }));
    await vi.waitFor(() => expect(order).toEqual(['frame']));
    await new Promise((r) => setTimeout(r, 50));
    expect(order).toEqual(['frame']);
    up.resolve();
    await vi.waitFor(() => expect(order).toEqual(['frame', 'background']));
  });
});

describe('background work and the user', () => {
  it('waits while the user clicks or types, and goes on once they stop', async () => {
    const { BACKGROUND_QUIET_MS } = await import('../plugin-sandbox/frame-start-queue');
    const start = vi.fn();
    document.dispatchEvent(new Event('pointerdown'));
    cancels.push(queueBackgroundStart(start));
    await new Promise((r) => setTimeout(r, 100));
    expect(start).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(start).toHaveBeenCalled(), { timeout: BACKGROUND_QUIET_MS + 1000 });
  });
});
