/**
 * Dismissing calendar notifications the server refused fails: the answer
 * used to be ignored, and a dismissed notification came back on the next
 * load.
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

describe('destroyCalendarEventNotifications', () => {
  it.each(['error', 'seterror', 'missing'] as const)('fails when the server refuses the call (%s)', async (mode) => {
    server.mode = mode;
    await expect(client.destroyCalendarEventNotifications(['n1'])).rejects.toThrow('Failed to dismiss calendar notifications');
  });

  it('fails when the server keeps the notification', async () => {
    server.mode = 'notset';
    await expect(client.destroyCalendarEventNotifications(['n1'])).rejects.toThrow('Failed to dismiss calendar notifications');
  });

  it('resolves when the notifications are gone', async () => {
    await expect(client.destroyCalendarEventNotifications(['n1'])).resolves.toBeUndefined();
  });
});

describe('destroyShareNotifications', () => {
  it.each(['error', 'seterror', 'missing', 'notset', 'notsetnodesc'] as const)('rejects a dismissal the server did not accept (%s)', async (mode) => {
    server.mode = mode;
    await expect(client.destroyShareNotifications(['n1'])).rejects.toThrow('Failed to dismiss share notifications');
  });

  it('resolves when the notifications are gone', async () => {
    await expect(client.destroyShareNotifications(['n1'])).resolves.toBeUndefined();
  });
});
