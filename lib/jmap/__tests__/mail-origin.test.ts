import { afterEach, describe, expect, it, vi } from 'vitest';
import { DemoJMAPClient } from '@/lib/demo/demo-client';
import { keepOrigins } from '@/lib/mail-origin';
import type { Email } from '../types';
import { JMAPClient } from '../client';
import { setOfflineHooks, type OfflineHooks } from '../offline-hooks';
import { originOf } from '../core/origin';
import { installFakeServer, PRIMARY, SERVER, SHARED, type FakeServer } from './fake-jmap-server';

const reads: Record<string, [string, (c: JMAPClient) => Promise<unknown>]> = {
  list: [PRIMARY, (c) => c.getEmails('mb-inbox')],
  'list, b': [SHARED, (c) => c.getEmails('mb-inbox', SHARED)],
  message: [PRIMARY, (c) => c.getEmail('e1')],
  'message, b': [SHARED, (c) => c.getEmail('e1', SHARED)],
  'some messages (push)': [SHARED, (c) => c.getSomeEmails(['e1'], SHARED)],
  conversation: [PRIMARY, (c) => c.getThreadEmails('t1')],
  'conversation, b': [SHARED, (c) => c.getThreadEmails('t1', SHARED)],
  search: [PRIMARY, (c) => c.searchEmails('invoice', 'mb-inbox', undefined, 20)],
  'filtered search': [SHARED, (c) => c.advancedSearchEmails({ from: 'ann' }, SHARED, 20)],
  'whole folder': [PRIMARY, (c) => c.getEmailsInMailbox('mb-inbox')],
  fields: [PRIMARY, (c) => c.getEmailFields(['e1'], ['subject'])],
  scheduled: [PRIMARY, (c) => c.getScheduledEmails()],
};
afterEach(() => { vi.unstubAllGlobals(); setOfflineHooks(null); });

/** The messages somewhere in an answer. */
const messagesIn = (value: unknown): object[] => {
  if (value instanceof Map) return [...value.values()].flatMap(messagesIn);
  if (Array.isArray(value)) return value.flatMap(messagesIn);
  if (!value || typeof value !== 'object') return [];
  const it = value as Record<string, unknown>;
  return typeof it.id === 'string' && ('subject' in it) ? [it] : Object.values(it).flatMap(messagesIn);
};

it.each(Object.keys(reads))('%s: every message says where it was read from', async (name) => {
  installFakeServer({ futureRelease: name === 'scheduled' });
  const client = new JMAPClient(SERVER, 'me@example.test', 'x');
  await client.connect();
  const [account, read] = reads[name];
  const found = messagesIn(await read(client));
  expect(found.length).toBeGreaterThan(0);
  expect(found.map((e) => originOf(e)?.account)).toEqual(found.map(() => account));
});

describe('messages the device answers with say where they were asked for', () => {
  const stored = () => ({ id: 'e1', threadId: 't1', subject: 'Invoice', receivedAt: '2026-01-02T03:04:05Z', keywords: {}, mailboxIds: { a: true }, from: [], to: [] });
  /** The local store's answer: rows without an account of their own. */
  const answerOf = async (_client: unknown, calls: Array<[string, Record<string, unknown>, string]>) => ({
    methodResponses: calls.map(([name, args, id]) => [name, name === 'Email/get' ? { accountId: args.accountId, list: [stored()], notFound: [] } : { accountId: args.accountId, ids: ['e1'], total: 1, position: 0 }, id]),
    sessionState: 's',
  });
  const connected = async (hooks: Partial<OfflineHooks>, mode: FakeServer['mode'] = 'ok') => {
    const server = installFakeServer();
    const client = new JMAPClient(SERVER, 'me@example.test', 'x');
    await client.connect();
    server.mode = mode;
    setOfflineHooks({ skipNetwork: () => false, answer: async () => null, record: () => {}, noteNetwork: () => {}, serverGone: async () => false, blob: async () => null, recordBlob: () => {}, holdUpload: async () => null, ...hooks });
    return client;
  };

  it('offline', async () => {
    const client = await connected({ skipNetwork: () => true, answer: answerOf as never });
    expect(originOf(await client.getEmail('e1', SHARED))?.account).toBe(SHARED);
    expect(originOf(await client.getEmail('e1'))?.account).toBe(PRIMARY);
  });

  it('in a search the server fails', async () => {
    const client = await connected({ searchLocal: answerOf as never }, 'http500');
    const { emails } = await client.searchEmails('invoice', 'mb-inbox', SHARED, 20);
    expect(emails.map((email) => [email.id, originOf(email)?.account])).toEqual([['e1', SHARED]]);
  });
});

it('in demo mode every message says where it was read from', async () => {
  const client = new DemoJMAPClient();
  const own = client.getAccountId();
  const shared = (await client.getAllMailboxes()).find((mailbox) => mailbox.isShared)!;
  const { emails } = await client.getEmails(undefined, own, 5);
  const inShared = await client.getEmails(shared.originalId ?? shared.id, shared.accountId, 5);
  expect(emails.map((email) => originOf(email)?.account)).toEqual(emails.map(() => own));
  expect(inShared.emails.map((email) => originOf(email)?.account)).toEqual(inShared.emails.map(() => shared.accountId));
  expect(originOf(await client.getEmail(emails[0].id))?.account).toBe(own);
  expect((await client.getThreadEmails(emails[0].threadId)).every((email) => originOf(email)?.account === own)).toBe(true);
});

it('in demo mode every folder names its account, as on a server', async () => {
  for (const profile of ['work', 'personal'] as const) {
    const client = new DemoJMAPClient(profile);
    await client.createMailbox('New');
    const folders = await client.getAllMailboxes();
    const others = folders.filter((folder) => folder.accountId !== client.getAccountId());
    expect(others.every((folder) => folder.isShared && folder.accountId)).toBe(true);
    for (const accountId of new Set(others.map((folder) => folder.accountId!))) {
      const asked = await client.getMailboxes(accountId);
      expect(asked.length).toBeGreaterThan(0);
      expect(asked.every((folder) => folder.isShared && folder.accountId === accountId)).toBe(true);
    }
  }
});

it('rows a plugin hands back say where the ones they were made from were read', async () => {
  installFakeServer();
  const client = new JMAPClient(SERVER, 'me@example.test', 'x');
  await client.connect();
  const { emails } = await client.getEmails('mb-inbox', SHARED);
  const back = structuredClone(emails).map((email) => ({ ...email, subject: 'changed' }));
  const added = { ...back[0], id: 'made-up' } as Email;
  keepOrigins(emails, [...back, added]);
  expect(back.map((email) => originOf(email)?.account)).toEqual(back.map(() => SHARED));
  // Its own row is of the same list.
  expect(originOf(added)?.account).toBe(SHARED);
});
