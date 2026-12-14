import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '../client';
import { installFakeServer, SERVER, type FakeServer } from './fake-jmap-server';

let server: FakeServer;
let client: JMAPClient;

beforeEach(async () => {
  server = installFakeServer();
  client = new JMAPClient(SERVER, 'me@example.test', 'secret');
  await client.connect();
  server.requests.length = 0;
});

afterEach(() => {
  client.disconnect();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('bulk changes require the list of messages to change', () => {
  it.each(['error', 'missing'] as const)('rejects a failed query before moving a folder or marking it read (%s)', async (mode) => {
    server.mode = mode;
    await expect(client.moveMailboxContents('inbox', 'trash')).rejects.toThrow('Email/query');
    await expect(client.markMailboxAsRead('inbox')).rejects.toThrow('Email/query');
    await expect(client.markAllAsRead()).rejects.toThrow('Email/query');
    expect(server.requests.flatMap(r => r.calls.map(c => c[0]))).not.toContain('Email/set');
  });

  it('requires the mailbox lookup when some folders are excluded', async () => {
    server.mode = 'firstok';
    await expect(client.markAllAsRead(['trash'])).rejects.toThrow('Email/get');
    expect(server.requests).toHaveLength(1);
  });

  it('does not report a finished tag migration when the query went unanswered', async () => {
    server.mode = 'missing';
    await expect(client.migrateKeyword('old', 'new')).rejects.toThrow('Failed to list emails with the keyword');
  });
});
