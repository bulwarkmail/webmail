/**
 * Tag and category-tab counts the server refused fail the call instead of
 * reading as 0. Every caller keeps the count it showed before when the call
 * fails (the tag and tab stores, the shared tags in the sidebar), so a badge
 * no longer drops to a wrong zero.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '../client';
import { installFakeServer, SERVER, type FakeServer } from './fake-jmap-server';

let server: FakeServer;
let client: JMAPClient;

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  server = installFakeServer();
  client = new JMAPClient(SERVER, 'me@example.test', 'secret');
  await client.connect();
});

afterEach(() => {
  client.disconnect();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const tabs = [{ id: 'all', filter: null }, { id: 'promo', filter: { hasKeyword: '$promo' } }];

describe('a refused count', () => {
  it.each(['error', 'firstok', 'missing'] as const)('fails getTagCounts (%s)', async (mode) => {
    server.mode = mode;
    await expect(client.getTagCounts(['red', 'blue'])).rejects.toThrow();
  });

  it.each(['error', 'firstok', 'missing'] as const)('fails getCategoryUnreadCounts (%s)', async (mode) => {
    server.mode = mode;
    await expect(client.getCategoryUnreadCounts('mb-inbox', tabs)).rejects.toThrow();
  });

  it('leaves answered counts as they are', async () => {
    await expect(client.getTagCounts(['red'])).resolves.toEqual({ red: { total: 2, unread: 2 } });
    await expect(client.getCategoryUnreadCounts('mb-inbox', tabs)).resolves.toEqual({ all: 2, promo: 2 });
  });
});
