// A frame kept for later (frame-keeper.ts) keeps the plugin's module state
// from the messages it showed. A sign-out of one account, of all of them or
// a wipe destroys every kept frame, and forgets which messages a plugin said
// yes or no to.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../registry', () => ({
  get: (id: string) => ({ plugin: { id }, bundleHash: 'h1', tier: 'untrusted', failed: false, slotOffers: [] }),
  subscribe: () => () => {},
}));

import { dropKeptFrames, keptFrameCount, parkFrame } from '../frame-keeper';
import { answerForMessage, rememberAnswerForMessage } from '../should-show-memory';
import { clearAllPluginStorage, clearPluginStorageForAccount } from '../storage-scope';

type WithMove = { moveBefore?: (node: Node, child: Node | null) => void };
const proto = Element.prototype as unknown as WithMove;

function keptFrame(pluginId: string) {
  const iframe = document.createElement('iframe');
  document.body.appendChild(iframe);
  const frame = { iframe, pluginId, closed: false, park: vi.fn(), destroy: vi.fn(() => { frame.closed = true; iframe.remove(); }) };
  expect(parkFrame(`${pluginId}|h1|untrusted|email-banner|0`, frame as never)).toBe(true);
  return frame;
}

beforeEach(() => {
  proto.moveBefore = function (this: Element, node: Node, child: Node | null) { this.insertBefore(node, child); };
});
afterEach(() => {
  dropKeptFrames();
  delete proto.moveBefore;
});

describe('kept plugin frames at sign-out and wipe', () => {
  it('are destroyed when one account signs out', () => {
    const a = keptFrame('parcels');
    const b = keptFrame('translate');
    rememberAnswerForMessage('parcels', 'h1', 'email-banner', 'desktop', 'm1', true);
    clearPluginStorageForAccount('acc-1');
    expect(keptFrameCount()).toBe(0);
    expect(a.destroy).toHaveBeenCalled();
    expect(b.destroy).toHaveBeenCalled();
    expect(answerForMessage('parcels', 'h1', 'email-banner', 'desktop', 'm1')).toBeUndefined();
  });

  it('are destroyed by a full sign-out or a wipe', () => {
    const a = keptFrame('parcels');
    rememberAnswerForMessage('parcels', 'h1', 'email-banner', 'desktop', 'm1', false);
    clearAllPluginStorage();
    expect(keptFrameCount()).toBe(0);
    expect(a.destroy).toHaveBeenCalled();
    expect(answerForMessage('parcels', 'h1', 'email-banner', 'desktop', 'm1')).toBeUndefined();
  });
});
