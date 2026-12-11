/**
 * Tag and category-tab counts the server refused fail the call instead of
 * reading as 0. Every caller keeps the count it showed before when the call
 * fails (the tag and tab stores, the shared tags in the sidebar), so a badge
 * no longer drops to a wrong zero.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '../client';
import { installFakeServer, SERVER, type FakeServer } from './fake-jmap-server';
import { countsGivenBefore } from '../tag-counts';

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

  it('hands over the tag counts the server did give with the failure', async () => {
    const answer = server.fetch.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
    server.fetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      if (init?.method !== 'POST' || !body?.methodCalls?.[0]?.[0]?.startsWith('Email/query')) return answer(input, init);
      // red is counted, blue refused.
      const methodResponses = body.methodCalls.map(([, , id]: [string, unknown, string]) => id.endsWith('_0')
        ? ['Email/query', { ids: [], total: id.startsWith('total') ? 5 : 1 }, id]
        : ['error', { type: 'forbidden' }, id]);
      return new Response(JSON.stringify({ methodResponses }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const failure = await client.getTagCounts(['red', 'blue']).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(countsGivenBefore(failure)).toEqual({ red: { total: 5, unread: 1 } });
  });

  it('leaves answered counts as they are', async () => {
    await expect(client.getTagCounts(['red'])).resolves.toEqual({ red: { total: 2, unread: 2 } });
    await expect(client.getCategoryUnreadCounts('mb-inbox', tabs)).resolves.toEqual({ all: 2, promo: 2 });
  });
});
