import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';
import type { IJMAPClient } from '../jmap/client-interface';
import type { Mailbox } from '../jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { PERM_PER_METHOD, dispatchApiCall } from '../plugin-sandbox/host-api';
import { resetPluginRateLimits } from '../plugin-sandbox/host-api-input';
import { snapshotHostFeatures } from '../plugin-sandbox/host-features';
import { withAssistantRuntime } from '../plugin-sandbox/assistant/runtime';
import { MAX_MAIL_QUERIES_PER_MINUTE } from '../plugin-sandbox/assistant/l';

// api.email.query: the assistant's mail search. One page with the total,
// paging, read state, stars, tags, a recipient in any field, a shared
// account, folders left out, and a count mode.

const READER = {
  id: 'reader', name: 'Reader', version: '1.0.0', author: 'test', description: '',
  type: 'hook', permissions: ['email:read'], grantedPermissions: ['email:read'], entrypoint: 'index.js',
  enabled: true, status: 'running', settings: {},
} as InstalledPlugin;
const query = (options?: unknown, plugin = READER) => dispatchApiCall(plugin, 'email.query', [options]) as Promise<{ emails: { id: string; accountId?: string; keywords: string[] }[]; total: number; position: number; hasMore: boolean }>;

const MAILBOXES = [
  { id: 'inbox', name: 'Inbox', role: 'inbox' },
  { id: 'junk', name: 'Junk', role: 'junk' },
  { id: 'trash', name: 'Trash', role: 'trash' },
  { id: 'team:inbox', originalId: 'inbox', name: 'Inbox', role: 'inbox', isShared: true, accountId: 'team' },
  { id: 'team:junk', originalId: 'tjunk', name: 'Junk', role: 'junk', isShared: true, accountId: 'team' },
] as unknown as Mailbox[];

const mail = (id: string, seen = false) => ({
  id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: seen ? { $seen: true } : {},
  from: [{ name: 'Ada', email: 'ada@example.org' }], to: [], subject: `Mail ${id}`, receivedAt: '2026-12-01T10:00:00Z',
  preview: '', hasAttachment: false, size: 10,
});

let client: Record<string, ReturnType<typeof vi.fn>>;
/** The filter and paging of the last list query. */
const asked = () => {
  const [mailboxId, accountId, limit, position, , , filter, order] = client.getEmails.mock.calls.at(-1)!;
  return { mailboxId, accountId, limit, position, filter, order };
};

beforeEach(() => {
  resetPluginRateLimits();
  client = {
    getEmails: vi.fn(async () => ({ emails: [mail('m1'), mail('m2', true)], hasMore: true, total: 137 })),
    getMailboxes: vi.fn(async () => MAILBOXES),
    getAccountId: vi.fn(() => 'me'),
  };
  useAuthStore.setState({ client: client as unknown as IJMAPClient });
  useEmailStore.setState({ mailboxes: MAILBOXES, selectedEmail: null });
});

afterEach(() => {
  useAuthStore.setState({ client: null });
});

describe('api.email.query', () => {
  it('answers a page with the total, where it starts and whether more follow', async () => {
    const out = await query({ from: 'ada', limit: 2, position: 50 });
    expect(asked()).toMatchObject({ mailboxId: undefined, accountId: undefined, limit: 2, position: 50, filter: { from: 'ada' } });
    expect(out).toMatchObject({ total: 137, position: 50, hasMore: true });
    expect(out.emails.map((m) => m.id)).toEqual(['m1', 'm2']);
    // Read state travels with each row.
    expect(out.emails.map((m) => m.keywords.includes('$seen'))).toEqual([false, true]);
    expect(out.emails[0].accountId).toBe('me');
  });

  it('starts at the first result with 20 a page, and takes at most 50', async () => {
    await query({ text: 'invoice' });
    expect(asked()).toMatchObject({ limit: 20, position: 0, order: [] });
    await expect(query({ text: 'x', limit: 51 })).rejects.toThrow(/limit must be a whole number from 1 to 50/);
    await expect(query({ text: 'x', position: -1 })).rejects.toThrow(/position must be a whole number/);
  });

  it('never says a total below what the page shows', async () => {
    client.getEmails.mockResolvedValueOnce({ emails: [mail('a'), mail('b')], hasMore: false, total: 0 });
    expect((await query({ text: 'x', position: 10 })).total).toBe(12);
    // A page past the last match keeps the server's total.
    client.getEmails.mockResolvedValueOnce({ emails: [], hasMore: false, total: 12 });
    expect((await query({ text: 'x', position: 50 })).total).toBe(12);
  });

  it('filters unread and read mail', async () => {
    await query({ unread: true });
    expect(asked().filter).toEqual({ notKeyword: '$seen' });
    await query({ unread: false });
    expect(asked().filter).toEqual({ hasKeyword: '$seen' });
  });

  it('filters starred mail and mail with attachments', async () => {
    await query({ flagged: true });
    expect(asked().filter).toEqual({ hasKeyword: '$flagged' });
    await query({ flagged: false });
    expect(asked().filter).toEqual({ notKeyword: '$flagged' });
    await query({ hasAttachment: true });
    expect(asked().filter).toEqual({ hasAttachment: true });
  });

  it('filters by sender, recipient, subject, body and words', async () => {
    await query({ from: 'ada@example.org', to: 'bo', subject: 'offer', body: 'price', text: 'steel' });
    expect(asked().filter).toEqual({ operator: 'AND', conditions: [{ text: 'steel' }, { from: 'ada@example.org' }, { to: 'bo' }, { subject: 'offer' }, { body: 'price' }] });
  });

  it('finds a recipient in To, Cc or Bcc', async () => {
    await query({ recipient: 'bo@example.org', unread: true });
    expect(asked().filter).toEqual({
      operator: 'AND',
      conditions: [{ notKeyword: '$seen' }, { operator: 'OR', conditions: [{ to: 'bo@example.org' }, { cc: 'bo@example.org' }, { bcc: 'bo@example.org' }] }],
    });
  });

  it('filters by a date range as exact instants', async () => {
    await query({ after: '2026-01-01', before: '2026-12-31T23:00:00Z' });
    expect(asked().filter).toEqual({ operator: 'AND', conditions: [{ after: '2026-01-01T00:00:00.000Z' }, { before: '2026-12-31T23:00:00.000Z' }] });
    await expect(query({ after: 'last week' })).rejects.toThrow(/after must be a date/);
  });

  it('filters by a tag or another keyword', async () => {
    await query({ keyword: '$label:work' });
    expect(asked().filter).toEqual({ hasKeyword: '$label:work' });
    await expect(query({ keyword: 'two words' })).rejects.toThrow(/keyword must be one JMAP keyword/);
  });

  it('searches one folder, a shared one in its own account', async () => {
    await query({ mailboxId: 'inbox', unread: true });
    expect(asked()).toMatchObject({ mailboxId: 'inbox', accountId: undefined });
    const out = await query({ mailboxId: 'team:inbox' });
    expect(asked()).toMatchObject({ mailboxId: 'inbox', accountId: 'team', filter: undefined });
    expect(out.emails[0].accountId).toBe('team');
    await expect(query({ mailboxId: 'nope' })).rejects.toThrow(/no mailbox with id "nope"/);
    await expect(query({ mailboxId: 'inbox', accountId: 'team' })).rejects.toThrow(/is not in that account/);
  });

  it('searches every folder of a shared account the login shows, and no other account', async () => {
    await query({ accountId: 'team', text: 'x' });
    expect(asked()).toMatchObject({ mailboxId: undefined, accountId: 'team' });
    await query({ accountId: 'me', text: 'x' });
    expect(asked()).toMatchObject({ accountId: undefined });
    await expect(query({ accountId: 'stranger', text: 'x' })).rejects.toThrow(/no account "stranger"/);
  });

  it('leaves folders out, by the ids the server knows them by', async () => {
    await query({ text: 'x', excludeMailboxIds: ['junk', 'trash'] });
    expect(asked().filter).toEqual({ operator: 'AND', conditions: [{ text: 'x' }, { inMailboxOtherThan: ['junk', 'trash'] }] });
    // In a shared account only its own folders count.
    await query({ accountId: 'team', excludeMailboxIds: ['junk', 'team:junk'] });
    expect(asked().filter).toEqual({ inMailboxOtherThan: ['tjunk'] });
    await expect(query({ mailboxId: 'inbox', excludeMailboxIds: ['junk'] })).rejects.toThrow(/needs a search without mailboxId/);
    await expect(query({ excludeMailboxIds: ['nope'] })).rejects.toThrow(/no mailbox with id "nope"/);
  });

  it('counts without handing over a message', async () => {
    const out = await query({ from: 'ada', after: '2026-01-01', countOnly: true, limit: 50, position: 30 });
    expect(asked()).toMatchObject({ limit: 1, position: 0 });
    expect(out).toEqual({ emails: [], total: 137, position: 0, hasMore: false });
  });

  it('lists oldest first when asked', async () => {
    await query({ from: 'ada', oldestFirst: true, limit: 1 });
    expect(asked().order).toEqual([{ criterion: 'receivedAt', direction: 'asc' }]);
  });

  it('lists the newest mail without any condition', async () => {
    await query();
    expect(asked()).toMatchObject({ mailboxId: undefined, filter: undefined, limit: 20 });
  });

  it('refuses unknown fields and wrong types', async () => {
    await expect(query({ unseen: true })).rejects.toThrow(/unknown property "unseen"/);
    await expect(query({ unread: 'yes' })).rejects.toThrow(/unread must be true or false/);
    expect(client.getEmails).not.toHaveBeenCalled();
  });

  it('needs email:read', async () => {
    expect(PERM_PER_METHOD['email.query']).toBe('email:read');
    const without = { ...READER, permissions: [], grantedPermissions: [] } as InstalledPlugin;
    await expect(query({ text: 'x' }, without)).rejects.toThrow(/lacks permission "email:read"/);
    expect(client.getEmails).not.toHaveBeenCalled();
  });

  it('stops a plugin that searches without end', async () => {
    for (let i = 0; i < MAX_MAIL_QUERIES_PER_MINUTE; i += 1) await query({ countOnly: true });
    await expect(query({ countOnly: true })).rejects.toThrow(/too many searches/);
  });

  it('is announced in api.host.features and on the plugin api', async () => {
    expect(snapshotHostFeatures()).toMatchObject({ mailQuery: true });
    const calls: unknown[][] = [];
    const api = withAssistantRuntime({ email: {} as Record<string, (o?: unknown) => unknown> }, async (method, args) => { calls.push([method, args]); return null; });
    api.email.query({ unread: true });
    expect(calls).toEqual([['email.query', [{ unread: true }]]]);
  });
});
