import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import type { JMAPClient } from '@/lib/jmap/client';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { emailHooks } from '@/lib/plugin-hooks';
import { undoMoveAction } from '@/lib/email-action-toast';
import { emailKeyFor, threadKeyFor } from '@/lib/thread-utils';
import { createClient } from '@/lib/__tests__/helpers/jmap-client';
import { jsonResponse } from '@/lib/__tests__/helpers/jmap-server';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { restoreBatchesFor } from '@/stores/email/restore-points';
import { useSettingsStore } from '@/stores/settings-store';
import { freshStores } from './helpers/fresh-stores';
import { makeMailbox } from './helpers/mail-rows';

// A search limited to a folder of another account than the open folder's: the
// own inbox is open and a shared mailbox's is searched, or the other way
// round. Message, conversation and folder ids are the same in both accounts,
// as Stalwart numbers them. Whatever is done with a hit is asked of the
// account searched, and the other account's mail stays as it is.

type Call = [string, Record<string, unknown>, string];
type Stored = { id: string; threadId: string; subject: string; mailboxIds: Record<string, boolean>; keywords: Record<string, boolean>; receivedAt: string };

/** The mail server: two accounts, `me` and `team`, each with its own m1, m2 and m3 in the folder `in`. */
let mail: Record<string, Stored[]>;
/** The accounts asked, by method, since the last reset. */
let asked: Array<[string, string]>;

const ROLES = { in: 'inbox', tr: 'trash', ju: 'junk', ar: 'archive', dr: 'drafts' };
const folders = Object.entries(ROLES).flatMap(([id, role]): Mailbox[] => [
  makeMailbox({ id, name: role, role, accountId: 'me' }),
  makeMailbox({ id: `team:${id}`, originalId: id, name: role, role, accountId: 'team', accountName: 'team@example.org', isShared: true }),
]);

function answer(method: string, args: Record<string, unknown>): Record<string, unknown> {
  const account = args.accountId as string;
  const list = (mail[account] ??= []);
  switch (method) {
    case 'Email/query': {
      const inside = JSON.stringify(args.filter ?? {}).match(/"inMailbox":"(\w+)"/)?.[1];
      const ids = list.filter((m) => !inside || m.mailboxIds[inside]).map((m) => m.id);
      const at = (args.position as number) ?? 0;
      return { accountId: account, ids: ids.slice(at, at + ((args.limit as number) ?? 50)), total: ids.length, position: at, queryState: 'q' };
    }
    case 'Email/get': {
      const ids = (args.ids as string[]) ?? list.map((m) => m.id);
      return { accountId: account, state: 's', list: structuredClone(list.filter((m) => ids.includes(m.id))), notFound: ids.filter((id) => !list.some((m) => m.id === id)) };
    }
    case 'Email/set': {
      for (const [id, patch] of Object.entries((args.update as Record<string, Record<string, unknown>>) ?? {})) {
        const message = list.find((m) => m.id === id);
        if (!message) continue;
        for (const [path, value] of Object.entries(patch)) {
          const [field, key] = path.split('/') as ['mailboxIds' | 'keywords', string | undefined];
          if (!key) message[field] = value as Record<string, boolean>;
          else if (value) message[field][key] = true;
          else delete message[field][key];
        }
      }
      mail[account] = list.filter((m) => !((args.destroy as string[]) ?? []).includes(m.id));
      return { accountId: account, updated: Object.fromEntries(Object.keys((args.update as object) ?? {}).map((id) => [id, null])), destroyed: args.destroy ?? [] };
    }
    case 'Mailbox/get':
      return { accountId: account, state: 's', list: Object.entries(ROLES).map(([id, role]) => makeMailbox({ id, name: role, role })) };
    case 'Thread/get':
      return { accountId: account, state: 's', list: (args.ids as string[]).map((id) => ({ id, emailIds: list.filter((m) => m.threadId === id).map((m) => m.id) })) };
    default:
      return { accountId: account, state: 's', list: [] };
  }
}

function serve(calls: Call[]) {
  const responses: Call[] = [];
  for (const [method, raw, id] of calls) {
    const args = { ...raw };
    for (const key of Object.keys(args).filter((k) => k.startsWith('#'))) {
      const { resultOf, path } = args[key] as { resultOf: string; path: string };
      const from = responses.find((r) => r[2] === resultOf)?.[1] ?? {};
      args[key.slice(1)] = path.split('/').filter(Boolean).reduce<unknown>((value, part) => (
        part === '*' ? value : Array.isArray(value) ? value.flatMap((v) => v[part]) : (value as Record<string, unknown>)?.[part]
      ), from) ?? [];
    }
    asked.push([method, args.accountId as string]);
    responses.push([method, answer(method, args), id]);
  }
  return jsonResponse({ methodResponses: responses, sessionState: 'x' });
}

const seed = (word: string): Stored[] => ['m1', 'm2', 'm3'].map((id, i) => ({
  id, threadId: `t-${id}`, subject: `${word} ${id}`, mailboxIds: { in: true }, keywords: {}, receivedAt: `2026-12-0${9 - i}T10:00:00Z`,
}));
const store = () => useEmailStore.getState();
let client: JMAPClient;

function setUp() {
  freshStores();
  mail = { me: seed('Own'), team: seed('Team') };
  asked = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => serve((JSON.parse(String(init?.body ?? '{}')) as { methodCalls?: Call[] }).methodCalls ?? [])));
  client = createClient();
  Object.assign(client, { accountId: 'me' });
  useAuthStore.setState({
    activeAccountId: 'carol', client,
    getClientForAccount: (id: string) => (id === 'carol' ? client : undefined),
    getAllConnectedClients: () => new Map([['carol', client]]),
  } as never);
  useSettingsStore.setState({ emailsPerPage: 2, deleteAction: 'trash', archiveMode: 'single' } as never);
  useEmailStore.setState({ mailboxes: folders, searchFilters: { ...DEFAULT_SEARCH_FILTERS } });
}
beforeEach(setUp);
afterEach(() => { vi.unstubAllGlobals(); });

const WAYS = [
  { way: 'the own inbox open, the shared one searched', open: 'in', searched: 'team:in', account: 'team', other: 'me', word: 'Team', id: (folder: string) => `team:${folder}` },
  { way: 'the shared inbox open, the own one searched', open: 'team:in', searched: 'in', account: 'me', other: 'team', word: 'Own', id: (folder: string) => folder },
];

/** Opens one folder, searches the other and gives back the first hit; the requests so far are forgotten. */
async function search({ open, searched }: (typeof WAYS)[number]): Promise<Email> {
  store().selectMailbox(open);
  store().setSearchMailboxId(searched);
  await store().searchEmails(client, 'word');
  asked = [];
  return store().emails[0];
}

describe.each(WAYS)('a hit of a search in another account, with $way', (way) => {
  const { account, other, word, id } = way;

  const changes: Array<[string, (hit: Email) => Promise<unknown>]> = [
    ['read', (hit) => store().markAsRead(client, hit.id, true, emailKeyFor(hit))],
    ['starred', (hit) => store().toggleStar(client, hit.id, emailKeyFor(hit))],
    ['tagged', (hit) => store().patchEmailKeywords(client, hit.id, { '$label:red': true }, emailKeyFor(hit))],
    ['marked as spam', (hit) => store().markAsSpam(client, hit.id, emailKeyFor(hit))],
    ['deleted', (hit) => store().deleteEmail(client, hit.id, false, emailKeyFor(hit))],
    ['deleted for good', (hit) => store().deleteEmail(client, hit.id, 'anywhere', emailKeyFor(hit))],
    ['moved', (hit) => store().moveToMailboxCrossAware(client, hit.id, id('dr'), emailKeyFor(hit))],
    ['dragged to a folder', (hit) => store().moveEmailsToMailbox(client, [hit.id], id('dr'), 'carol', [hit])],
  ];
  it.each(changes)('is %s in its own account', async (_what, change) => {
    const hit = await search(way);
    expect(hit.subject).toBe(`${word} m1`);
    const before = structuredClone(mail);
    await change(hit);
    expect(new Set(asked.filter(([method]) => method === 'Email/set').map(([, asks]) => asks))).toEqual(new Set([account]));
    expect(mail[account]).not.toEqual(before[account]);
    expect(mail[account].map((m) => m.subject).filter((subject) => !subject.startsWith(word))).toEqual([]);
    expect(mail[other]).toEqual(before[other]);
  });

  const batches: Array<[string, () => Promise<unknown>]> = [
    ['read', () => store().batchMarkAsRead(client, true)],
    ['archived', () => store().batchArchive(client)],
    ['marked as spam', () => store().batchMarkAsSpam(client, store().emails.map((e) => e.id))],
    ['deleted', () => store().batchDelete(client)],
    ['moved', () => store().batchMoveToMailbox(client, id('dr'))],
  ];
  it.each(batches)('is %s with the others ticked in their account', async (_what, change) => {
    await search(way);
    store().selectAllEmails();
    const before = structuredClone(mail);
    await change();
    expect(new Set(asked.filter(([method]) => method === 'Email/set').map(([, asks]) => asks))).toEqual(new Set([account]));
    const changed = mail[account].filter((m, i) => JSON.stringify(m) !== JSON.stringify(before[account][i]));
    expect(changed.map((m) => m.subject)).toEqual([`${word} m1`, `${word} m2`]);
    expect(mail[other]).toEqual(before[other]);
  });

  it('is back in its folder after Undo', async () => {
    const hit = await search(way);
    const before = structuredClone(mail);
    const restore = restoreBatchesFor(useEmailStore.getState, [hit], client);
    await store().deleteEmail(client, hit.id, false, emailKeyFor(hit));
    expect(mail[account]).not.toEqual(before[account]);
    await undoMoveAction(useEmailStore.getState, client, restore, { undo: 'Undo', done: 'done', failed: 'failed' })!.onClick();
    expect(mail).toEqual(before);
  });

  it('is opened and unfolded from its own account', async () => {
    const hit = await search(way);
    expect((await store().fetchEmailContent(client, hit.id))?.subject).toBe(`${word} m1`);
    await store().fetchThreadEmails(client, threadKeyFor(hit));
    expect(store().threadEmailsCache.get(threadKeyFor(hit))?.map((e) => e.subject)).toEqual([`${word} m1`]);
    expect(new Set(asked.map(([, asks]) => asks))).toEqual(new Set([account]));
  });

  // Every way a hit gets into the list: deleting the last one has to reach its account.
  const arrivals: Array<[string, () => Promise<unknown>]> = [
    ['from a search with filters', async () => {
      useEmailStore.setState({ searchQuery: '', searchFilters: { ...DEFAULT_SEARCH_FILTERS, from: 'ann@example.org' } });
      await store().advancedSearch(client);
    }],
    ['on the next page', () => store().loadMoreEmails(client)],
    ['with a refresh', () => store().refreshCurrentMailbox(client)],
    ['from a plugin', async () => {
      emailHooks.onSearchResults.register('p', () => ['m3']);
      await store().searchEmails(client, 'other word');
    }],
    ['late from a plugin', async () => {
      const late = Promise.withResolvers<string[]>();
      emailHooks.onSearchResults.register('p', () => late.promise);
      await store().searchEmails(client, 'other word');
      late.resolve(['m3']);
      await vi.waitFor(() => expect(store().emails).toHaveLength(3));
    }],
  ];
  it.each(arrivals)('is told apart when it comes %s', async (_how, arrive) => {
    await search(way);
    await arrive();
    const before = structuredClone(mail);
    const last = store().emails.at(-1)!;
    expect(last.subject).toMatch(new RegExp(`^${word} `));
    await store().deleteEmail(client, last.id, false, emailKeyFor(last));
    expect(mail[account].find((m) => m.id === last.id)?.mailboxIds).toEqual({ tr: true });
    expect(mail[other]).toEqual(before[other]);
  });

  // The list outlives the search for a moment when it is cleared, and longer when it is kept for the next start.
  it.each(batches)('is %s with the others in their account also when the list no longer is a search', async (_what, change) => {
    await search(way);
    useEmailStore.setState({ searchQuery: '' });
    store().selectAllEmails();
    const before = structuredClone(mail);
    await change();
    expect(mail[account]).not.toEqual(before[account]);
    expect(mail[other]).toEqual(before[other]);
  });

  it('is left alone, and the other account too, when its login is gone', async () => {
    const hit = await search(way);
    const before = structuredClone(mail);
    useAuthStore.setState({ getClientForAccount: () => undefined } as never);
    await expect(store().deleteEmail(client, hit.id, false, emailKeyFor(hit))).rejects.toThrow('Not connected');
    expect(mail).toEqual(before);
  });
});

// The search is cleared with more hits listed than a page holds, and a push reads the open folder
// before its list is there: its first page stands above the hits left over.
describe.each(WAYS)('a list of the folder with hits left from a search, with $way', (way) => {
  const { account, other, id } = way;
  const openId = (folder: string) => (other === 'me' ? folder : `team:${folder}`);

  /** The folder's m1 and m2, then the search's m3. */
  async function mixed(): Promise<{ row: Email; hit: Email }> {
    await search(way);
    await store().loadMoreEmails(client);
    useEmailStore.setState({ searchQuery: '' });
    await store().refreshCurrentMailbox(client);
    const [row, , hit] = store().emails;
    expect([row, hit].map((e) => [e.id, e.sourceAccountId])).toEqual([['m1', undefined], ['m3', account]]);
    asked = [];
    return { row, hit };
  }
  /** The messages that are not as they were, by account. */
  const changedSince = (before: typeof mail) => Object.fromEntries(Object.keys(before).map((name) => [name,
    before[name].filter((m) => JSON.stringify(m) !== JSON.stringify(mail[name].find((now) => now.id === m.id))).map((m) => m.id)]));

  const single: Array<[string, (email: Email, folder: (role: string) => string) => Promise<unknown>]> = [
    ['read', (e) => store().markAsRead(client, e.id, true, emailKeyFor(e))],
    ['starred', (e) => store().toggleStar(client, e.id, emailKeyFor(e))],
    ['tagged', (e) => store().patchEmailKeywords(client, e.id, { '$label:red': true }, emailKeyFor(e))],
    ['marked as spam', (e) => store().markAsSpam(client, e.id, emailKeyFor(e))],
    ['deleted', (e) => store().deleteEmail(client, e.id, false, emailKeyFor(e))],
    ['deleted for good', (e) => store().deleteEmail(client, e.id, 'anywhere', emailKeyFor(e))],
    ['moved', (e, folder) => store().moveToMailboxCrossAware(client, e.id, folder('dr'), emailKeyFor(e))],
    ['dragged to a folder', (e, folder) => store().moveEmailsToMailbox(client, [e.id], folder('dr'), 'carol', [e])],
    ['ticked and read', () => store().batchMarkAsRead(client, true)],
    ['ticked and tagged', () => store().batchSetTag(client, 'red', true)],
    ['ticked and archived', () => store().batchArchive(client)],
    ['ticked and marked as spam', (e) => store().batchMarkAsSpam(client, [e.id])],
    ['ticked and deleted', () => store().batchDelete(client)],
    ['ticked and deleted for good', () => store().batchDelete(client, undefined, undefined, true)],
    ['ticked and moved', (_e, folder) => store().batchMoveToMailbox(client, folder('dr'))],
  ];
  it.each(single)('has each row %s in its own account', async (_what, change) => {
    const { row } = await mixed();
    let before = structuredClone(mail);
    useEmailStore.setState({ selectedEmailKeys: new Set([emailKeyFor(row)]) });
    await change(row, openId);
    expect(changedSince(before)).toEqual({ [other]: ['m1'], [account]: [] });

    setUp();
    const { hit } = await mixed();
    before = structuredClone(mail);
    useEmailStore.setState({ selectedEmailKeys: new Set([emailKeyFor(hit)]) });
    await change(hit, id);
    expect(changedSince(before)).toEqual({ [other]: [], [account]: ['m3'] });
  });

  it.each(single.filter(([what]) => /^ticked/.test(what) && !/moved/.test(what)))('has rows of both %s, each in its own account', async (what, change) => {
    const { row, hit } = await mixed();
    const before = structuredClone(mail);
    useEmailStore.setState({ selectedEmailKeys: new Set([row, hit].map(emailKeyFor)) });
    await change(row, openId);
    if (what.includes('spam')) await change(hit, id);
    expect(changedSince(before)).toEqual({ [other]: ['m1'], [account]: ['m3'] });
  });

  it('unfolds each conversation from its own account', async () => {
    const { row, hit } = await mixed();
    for (const email of [row, hit]) await store().fetchThreadEmails(client, threadKeyFor(email));
    expect([row, hit].map((e) => store().threadEmailsCache.get(threadKeyFor(e))?.map((m) => m.subject))).toEqual([[row.subject], [hit.subject]]);
  });
});

describe('a hit of a search in a folder of the open folder\'s account', () => {
  it('is listed as in the folder itself, without a source', async () => {
    const hit = await search({ ...WAYS[0], open: 'team:tr' });
    expect(hit.subject).toBe('Team m1');
    expect(emailKeyFor(hit)).toBe('m1');
  });
});

describe('a hit found before the folder list is there', () => {
  it('is acted on in the account that was asked once the list is in', async () => {
    useEmailStore.setState({ mailboxes: [] });
    const hit = await search(WAYS[1]);
    expect(hit.subject).toBe('Own m1');
    useEmailStore.setState({ mailboxes: folders });
    const before = structuredClone(mail);
    await store().deleteEmail(client, hit.id, 'anywhere', emailKeyFor(hit));
    expect(mail.team).toEqual(before.team);
    expect(mail.me.map((m) => m.id)).toEqual(['m2', 'm3']);
  });
});
