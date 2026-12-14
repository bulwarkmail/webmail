/**
 * Turning notifications off destroys the device's PushSubscription. When the
 * server refuses that, the call fails: it used to resolve, the user was told
 * notifications were off, and the server kept sending them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '../client';
import { installFakeServer, SERVER, type FakeServer } from './fake-jmap-server';

let server: FakeServer;
let client: JMAPClient;

beforeEach(async () => {
  server = installFakeServer();
  client = new JMAPClient(SERVER, 'me@example.test', 'secret');
  await client.connect();
});

afterEach(() => {
  client.disconnect();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('destroyPushSubscription', () => {
  it('fails when the server refuses the call', async () => {
    server.mode = 'error';
    await expect(client.destroyPushSubscription('ps1')).rejects.toThrow('PushSubscription/set refused');
  });

  it('fails when the server keeps the subscription', async () => {
    server.mode = 'notset';
    await expect(client.destroyPushSubscription('ps1')).rejects.toThrow('PushSubscription/set refused');
  });

  it('fails when no answer comes back', async () => {
    server.mode = 'missing';
    await expect(client.destroyPushSubscription('ps1')).rejects.toThrow();
  });

  it('resolves when the subscription is gone', async () => {
    await expect(client.destroyPushSubscription('ps1')).resolves.toBeUndefined();
  });

  it('resolves when it was gone already', async () => {
    const answer = server.fetch.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
    server.fetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
      if (init?.method !== 'POST') return answer(input, init);
      const methodResponses = [['PushSubscription/set', { notDestroyed: { ps1: { type: 'notFound' } } }, '0']];
      return new Response(JSON.stringify({ methodResponses }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    await expect(client.destroyPushSubscription('ps1')).resolves.toBeUndefined();
  });
});
