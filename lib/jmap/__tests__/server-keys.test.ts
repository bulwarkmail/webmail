import { afterEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '../client';
import { buildShareSetCalls } from '../share-batch';
import type { StateChange } from '../core/protocol';

// Account ids, type names and object ids are the server's words. None of them
// may name something every object on the page shares.

const before = Object.getOwnPropertyNames(Object.prototype);
afterEach(() => {
  for (const name of Object.getOwnPropertyNames(Object.prototype)) {
    if (!before.includes(name)) delete (Object.prototype as unknown as Record<string, unknown>)[name];
  }
  vi.restoreAllMocks();
});

type Push = {
  processSSEEvent(raw: string): void;
  checkForStateChanges(): Promise<void>;
  fetchPolledStateResponses(): Promise<unknown>;
  stateChangeCallback: (change: StateChange) => void;
};

function push() {
  const client = new JMAPClient('https://mail.example.test', 'user', 'password') as unknown as Push;
  const received: StateChange[] = [];
  client.stateChangeCallback = (change) => received.push(change);
  return { client, received };
}

describe('server ids used as keys', () => {
  it('keeps a pushed state change in its own map', () => {
    const { client, received } = push();
    client.processSSEEvent('event: state\ndata: {"@type":"StateChange","changed":{"__proto__":{"planted":"yes"},"c":{"Email":"s1"}}}');
    expect('planted' in {}).toBe(false);
    expect(received[0].changed.c).toEqual({ Email: 's1' });
  });

  it('keeps a polled state change in its own map', async () => {
    const { client } = push();
    let poll = 0;
    client.fetchPolledStateResponses = async () => [['Email/get', { state: `s${poll++}` }, 'eml:__proto__']];
    await client.checkForStateChanges();
    await client.checkForStateChanges();
    expect('Email' in {}).toBe(false);
  });

  it('keeps a sharing change in its own map', () => {
    buildShareSetCalls(
      [{ kind: 'mailbox', accountId: 'a', id: '__proto__', name: 'x', principalId: 'p', rights: null }],
      { maxObjectsInSet: 500 },
    );
    expect('shareWith/p' in {}).toBe(false);
  });
});
