import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { JMAPClient } from '../jmap/client';
import { IncompleteDeleteError } from '../jmap/delete-error';
import { jmapSession, jsonResponse } from './helpers/jmap-server';

let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  fetchSpy = vi.spyOn(globalThis, 'fetch');
});

afterEach(() => {
  fetchSpy.mockRestore();
});

async function connectedClient(): Promise<JMAPClient> {
  fetchSpy.mockResolvedValueOnce(jsonResponse(jmapSession()));
  const client = JMAPClient.withBearer('https://mail.example.com', 'token123', 'user@test.com');
  await client.connect();
  fetchSpy.mockReset();
  return client;
}

interface StoredEmail {
  id: string;
  mailboxIds: Record<string, boolean>;
  keywords: Record<string, boolean>;
}

function unescapePointer(token: string): string {
  return token.replace(/~1/g, '/').replace(/~0/g, '~');
}

/**
 * Stateful stand-in for a JMAP mailbox: Email/query + Email/get return one
 * page of remaining ids and their `mailboxIds` plus `state`; Email/set checks
 * `ifInState`, applies updates (`mailboxIds/<folder>: null` or move) and
 * destroys. Omits `total` as a server may without `calculateTotal`.
 */
function makeFolderServer(opts: {
  emails: StoredEmail[];
  failAllWrites?: boolean;
  refuseIds?: string[];
  onBeforeSet?: (
    args: Record<string, unknown>,
    api: { emails: Map<string, StoredEmail>; bumpState: () => void; setCount: number },
  ) => void;
}) {
  const emails = new Map<string, StoredEmail>(
    opts.emails.map((e) => [e.id, { id: e.id, mailboxIds: { ...e.mailboxIds }, keywords: { ...e.keywords } }]),
  );
  let stateSeq = 1;
  let setCount = 0;
  const currentState = () => `s-${stateSeq}`;
  const bumpState = () => { stateSeq++; };
  const queryBatchSizes: number[] = [];
  const updates: Array<Record<string, Record<string, unknown>>> = [];
  const setCalls: Array<Record<string, unknown>> = [];

  const handler = async (_url: string, init: RequestInit): Promise<Response> => {
    const body = JSON.parse(init.body as string) as { methodCalls: Array<[string, Record<string, unknown>, string]> };
    const methodResponses: Array<[string, Record<string, unknown>, string]> = [];

    for (const [method, args, callId] of body.methodCalls) {
      if (method === 'Email/query') {
        const filter = args.filter as { inMailbox?: string } | undefined;
        const matched = [...emails.values()]
          .filter((e) => !filter?.inMailbox || e.mailboxIds[filter.inMailbox] === true)
          .map((e) => e.id);
        const limit = typeof args.limit === 'number' ? args.limit : matched.length;
        const page = matched.slice(0, limit);
        queryBatchSizes.push(page.length);
        methodResponses.push(['Email/query', { ids: page }, callId]);
      } else if (method === 'Email/get') {
        let ids: string[] = [];
        if (Array.isArray(args.ids)) {
          ids = args.ids as string[];
        } else if (args['#ids'] && typeof args['#ids'] === 'object') {
          const ref = args['#ids'] as { resultOf: string };
          const prev = methodResponses.find(([, , id]) => id === ref.resultOf);
          ids = (prev?.[1].ids as string[]) ?? [];
        }
        const list: Array<Record<string, unknown>> = [];
        const notFound: string[] = [];
        for (const id of ids) {
          const item = emails.get(id);
          if (item) list.push({ id: item.id, mailboxIds: { ...item.mailboxIds } });
          else notFound.push(id);
        }
        methodResponses.push(['Email/get', { state: currentState(), list, notFound }, callId]);
      } else if (method === 'Email/set') {
        setCount++;
        setCalls.push(args);
        opts.onBeforeSet?.(args, { emails, bumpState, setCount });
        const oldState = currentState();
        if (typeof args.ifInState === 'string' && args.ifInState !== oldState) {
          methodResponses.push(['error', { type: 'stateMismatch', description: 'State changed' }, callId]);
          continue;
        }

        const updated: Record<string, null> = {};
        const notUpdated: Record<string, { type: string; description?: string }> = {};
        const destroyed: string[] = [];
        const notDestroyed: Record<string, { type: string; description?: string }> = {};
        let mutated = false;

        const updateMap = args.update as Record<string, Record<string, unknown>> | undefined;
        if (updateMap) {
          updates.push(updateMap);
          for (const [id, patch] of Object.entries(updateMap)) {
            if (opts.failAllWrites || opts.refuseIds?.includes(id)) {
              notUpdated[id] = { type: 'forbidden', description: 'Message is on hold' };
              continue;
            }
            const item = emails.get(id);
            if (!item) {
              notUpdated[id] = { type: 'notFound' };
              continue;
            }
            const nextMailboxes = { ...item.mailboxIds };
            const nextKeywords = { ...item.keywords };
            for (const [key, value] of Object.entries(patch)) {
              if (key === 'mailboxIds' && value && typeof value === 'object') {
                for (const k of Object.keys(nextMailboxes)) delete nextMailboxes[k];
                Object.assign(nextMailboxes, value);
              } else if (key.startsWith('mailboxIds/')) {
                const mb = unescapePointer(key.slice('mailboxIds/'.length));
                if (value === null) delete nextMailboxes[mb];
                else if (value === true) nextMailboxes[mb] = true;
              } else if (key.startsWith('keywords/')) {
                const kw = unescapePointer(key.slice('keywords/'.length));
                if (value === null) delete nextKeywords[kw];
                else if (value === true) nextKeywords[kw] = true;
              }
            }
            if (!Object.values(nextMailboxes).some((v) => v === true)) {
              notUpdated[id] = { type: 'invalidProperties', description: 'Message has to belong to at least one mailbox.' };
              continue;
            }
            item.mailboxIds = nextMailboxes;
            item.keywords = nextKeywords;
            updated[id] = null;
            mutated = true;
          }
        }

        const destroyIds = Array.isArray(args.destroy) ? (args.destroy as string[]) : [];
        for (const id of destroyIds) {
          if (opts.failAllWrites || opts.refuseIds?.includes(id)) {
            notDestroyed[id] = { type: 'forbidden', description: 'Message is on hold' };
            continue;
          }
          if (emails.delete(id)) {
            destroyed.push(id);
            mutated = true;
          } else {
            notDestroyed[id] = { type: 'notFound' };
          }
        }

        if (mutated) bumpState();
        methodResponses.push(['Email/set', {
          oldState,
          newState: currentState(),
          updated,
          destroyed,
          ...(Object.keys(notUpdated).length ? { notUpdated } : {}),
          ...(Object.keys(notDestroyed).length ? { notDestroyed } : {}),
        }, callId]);
      }
    }

    return jsonResponse({ methodResponses });
  };

  const inMailbox = (mb: string) => [...emails.values()].filter((e) => e.mailboxIds[mb] === true);

  return { handler, emails, queryBatchSizes, updates, setCalls, inMailbox };
}

function singleEmails(count: number, mailbox = 'mailbox-1'): StoredEmail[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `email-${i}`,
    mailboxIds: { [mailbox]: true },
    keywords: {},
  }));
}

function mixedEmails(singleCount: number, sharedCount: number, mailbox = 'mailbox-1', other = 'other-box'): StoredEmail[] {
  const shared = Array.from({ length: sharedCount }, (_, i) => ({
    id: `shared-${i}`,
    mailboxIds: { [mailbox]: true, [other]: true },
    keywords: {},
  }));
  return [...shared, ...singleEmails(singleCount, mailbox)];
}

describe('JMAPClient.emptyMailbox', () => {
  // Regression for #711: the loop used to stop after one batch when the server
  // omitted `total`, leaving folders with thousands of emails nearly full.
  it('destroys every email in a mailbox larger than one batch', async () => {
    const client = await connectedClient();
    const server = makeFolderServer({ emails: singleEmails(1200) });
    fetchSpy.mockImplementation(server.handler as never);

    const destroyed = await client.emptyMailbox('mailbox-1');

    expect(destroyed).toBe(1200);
    expect(server.inMailbox('mailbox-1')).toHaveLength(0);
    expect(server.queryBatchSizes).toEqual([500, 500, 200]);
    for (const call of server.setCalls) {
      expect(call.ifInState).toBeTruthy();
    }
  });

  it('issues a final confirming query when the count is an exact multiple of the batch size', async () => {
    const client = await connectedClient();
    const server = makeFolderServer({ emails: singleEmails(1000) });
    fetchSpy.mockImplementation(server.handler as never);

    const destroyed = await client.emptyMailbox('mailbox-1');

    expect(destroyed).toBe(1000);
    expect(server.queryBatchSizes).toEqual([500, 500, 0]);
  });

  it('stops and reports it when the server refuses to destroy', async () => {
    const client = await connectedClient();
    const server = makeFolderServer({ emails: singleEmails(1200), failAllWrites: true });
    fetchSpy.mockImplementation(server.handler as never);

    await expect(client.emptyMailbox('mailbox-1')).rejects.toThrow();
    expect(server.queryBatchSizes).toEqual([500]);
  });

  it('deletes the rest of the folder when the server refuses one message', async () => {
    const client = await connectedClient();
    const server = makeFolderServer({ emails: singleEmails(1200), refuseIds: ['email-0'] });
    fetchSpy.mockImplementation(server.handler as never);

    const error = await client.emptyMailbox('mailbox-1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(IncompleteDeleteError);
    expect((error as IncompleteDeleteError).destroyedIds).toHaveLength(1199);
    expect(Object.keys((error as IncompleteDeleteError).notDestroyed)).toEqual(['email-0']);
    expect(server.inMailbox('mailbox-1').map((e) => e.id)).toEqual(['email-0']);
  });

  it('rejects an HTTP-success response when the mailbox query was refused', async () => {
    const client = await connectedClient();
    fetchSpy.mockResolvedValue(jsonResponse({ methodResponses: [
      ['error', { type: 'accountNotFound', description: 'Mailbox owner is unavailable' }, '0'],
      ['error', { type: 'invalidResultReference' }, '1'],
    ] }));

    await expect(client.emptyMailbox('mailbox-1', 'owner')).rejects.toMatchObject({
      message: 'Mailbox owner is unavailable',
      jmapType: 'accountNotFound',
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('returns zero without extra requests for an already empty mailbox', async () => {
    const client = await connectedClient();
    const server = makeFolderServer({ emails: [] });
    fetchSpy.mockImplementation(server.handler as never);

    const destroyed = await client.emptyMailbox('mailbox-1');

    expect(destroyed).toBe(0);
    expect(server.queryBatchSizes).toEqual([0]);
    expect(server.setCalls).toHaveLength(0);
  });

  it('only removes the emptied folder from messages that are also in another folder', async () => {
    const client = await connectedClient();
    const server = makeFolderServer({ emails: mixedEmails(580, 20, 'mailbox-1', 'other-box') });
    fetchSpy.mockImplementation(server.handler as never);

    const count = await client.emptyMailbox('mailbox-1');

    expect(count).toBe(600);
    expect(server.inMailbox('mailbox-1')).toHaveLength(0);
    expect(server.inMailbox('other-box')).toHaveLength(20);
    expect(server.emails.size).toBe(20);
    for (const email of server.inMailbox('other-box')) {
      expect(email.mailboxIds).toEqual({ 'other-box': true });
    }
    expect(server.updates[0]['shared-0']).toEqual({ 'mailboxIds/mailbox-1': null });
  });

  it('keeps a Trash message that is also in Inbox when emptying Trash', async () => {
    const client = await connectedClient();
    const server = makeFolderServer({ emails: mixedEmails(15, 4, 'trash-1', 'inbox-1') });
    fetchSpy.mockImplementation(server.handler as never);

    const count = await client.emptyMailbox('trash-1');

    expect(count).toBe(19);
    expect(server.inMailbox('trash-1')).toHaveLength(0);
    expect(server.inMailbox('inbox-1')).toHaveLength(4);
    expect(server.emails.size).toBe(4);
  });

  it('drains multiple batches when every message in the folder is also in another folder', async () => {
    const client = await connectedClient();
    const server = makeFolderServer({ emails: mixedEmails(0, 1200, 'mailbox-1', 'other-box') });
    fetchSpy.mockImplementation(server.handler as never);

    const count = await client.emptyMailbox('mailbox-1');

    expect(count).toBe(1200);
    expect(server.inMailbox('mailbox-1')).toHaveLength(0);
    expect(server.inMailbox('other-box')).toHaveLength(1200);
  });

  it('re-reads and protects a message copied to another folder before Email/set runs', async () => {
    const client = await connectedClient();
    let copied = false;
    const server = makeFolderServer({
      emails: singleEmails(10, 'mailbox-1'),
      onBeforeSet: (_args, { emails, bumpState }) => {
        if (!copied) {
          copied = true;
          emails.get('email-3')!.mailboxIds['other-box'] = true;
          bumpState();
        }
      },
    });
    fetchSpy.mockImplementation(server.handler as never);

    const count = await client.emptyMailbox('mailbox-1');

    expect(count).toBe(10);
    expect(server.inMailbox('mailbox-1')).toHaveLength(0);
    expect(server.inMailbox('other-box').map((e) => e.id)).toEqual(['email-3']);
    expect(server.emails.size).toBe(1);
    expect(server.setCalls).toHaveLength(2);
    for (const call of server.setCalls) expect(call.ifInState).toBeTruthy();
  });

  it('stops and reports partial progress when stateMismatch repeats without progress, never writing unchecked', async () => {
    const client = await connectedClient();
    const server = makeFolderServer({
      emails: singleEmails(600, 'mailbox-1'),
      onBeforeSet: (_args, { bumpState, setCount }) => {
        // First batch succeeds; every subsequent attempt hits stateMismatch.
        if (setCount > 1) bumpState();
      },
    });
    fetchSpy.mockImplementation(server.handler as never);

    const error = await client.emptyMailbox('mailbox-1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(IncompleteDeleteError);
    expect((error as IncompleteDeleteError).destroyedIds).toHaveLength(500);
    expect(server.inMailbox('mailbox-1')).toHaveLength(100);
    for (const call of server.setCalls) expect(call.ifInState).toBeTruthy();
  });

  it('keeps a refused multi-folder message in both folders while emptying the rest', async () => {
    const client = await connectedClient();
    const server = makeFolderServer({
      emails: mixedEmails(5, 2, 'mailbox-1', 'other-box'),
      refuseIds: ['shared-0'],
    });
    fetchSpy.mockImplementation(server.handler as never);

    const error = await client.emptyMailbox('mailbox-1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(IncompleteDeleteError);
    expect((error as IncompleteDeleteError).destroyedIds).toHaveLength(6);
    expect(Object.keys((error as IncompleteDeleteError).notDestroyed)).toEqual(['shared-0']);
    expect(server.emails.get('shared-0')?.mailboxIds).toEqual({ 'mailbox-1': true, 'other-box': true });
    expect(server.emails.get('shared-1')?.mailboxIds).toEqual({ 'other-box': true });
  });
  it('stops with an error and does not destroy a message whose Email/get entry omits mailboxIds', async () => {
    const client = await connectedClient();
    const setCalls: unknown[] = [];
    fetchSpy.mockImplementation((async (_url: string, init: RequestInit) => {
      const { methodCalls } = JSON.parse(init.body as string);
      if (methodCalls[0][0] === 'Email/query') {
        return jsonResponse({
          methodResponses: [
            ['Email/query', { ids: ['m1'] }, '0'],
            ['Email/get', { state: 's-1', list: [{ id: 'm1' }], notFound: [] }, '1'],
          ],
        });
      }
      setCalls.push(methodCalls);
      return jsonResponse({ methodResponses: [['Email/set', { destroyed: ['m1'] }, '0']] });
    }) as never);

    await expect(client.emptyMailbox('mailbox-1')).rejects.toThrow('Failed to empty folder');
    expect(setCalls).toEqual([]);
  });

  it('stops instead of looping forever when a lagging query index keeps returning full pages of gone ids', async () => {
    const client = await connectedClient();
    const staleIds = Array.from({ length: 500 }, (_, i) => `stale-${i}`);
    let calls = 0;
    fetchSpy.mockImplementation((async () => {
      calls++;
      return jsonResponse({
        methodResponses: [
          ['Email/query', { ids: staleIds }, '0'],
          ['Email/get', { state: 's-1', list: [], notFound: staleIds }, '1'],
        ],
      });
    }) as never);

    await expect(client.emptyMailbox('mailbox-1')).rejects.toThrow('Failed to empty folder');
    expect(calls).toBe(6);
  });

  it('destroys Trash messages directly without Email/get or ifInState when keepOtherFolders is false (All Mail / Gmail)', async () => {
    const client = await connectedClient();
    const gmailTrash: StoredEmail[] = [
      { id: 'm_1', mailboxIds: { all: true, l_TRASH: true, l_CATEGORY_PROMOTIONS: true }, keywords: {} },
      { id: 'm_2', mailboxIds: { all: true, l_TRASH: true, l_Label_1: true }, keywords: {} },
    ];

    // When the proxy refuses Email/set destroy (permanent deletion disabled),
    // messages stay in Trash and nothing returns to All Mail.
    const refusing = makeFolderServer({ emails: gmailTrash, failAllWrites: true });
    fetchSpy.mockImplementation(refusing.handler as never);
    await expect(client.emptyMailbox('l_TRASH', undefined, { keepOtherFolders: false })).rejects.toThrow();
    expect(refusing.setCalls).toEqual([{ accountId: 'acct-1', destroy: ['m_1', 'm_2'] }]);
    expect(refusing.emails.get('m_1')?.mailboxIds).toEqual({ all: true, l_TRASH: true, l_CATEGORY_PROMOTIONS: true });

    // When destroy is allowed, messages are destroyed directly with query + set only (no Email/get, no ifInState).
    const allowing = makeFolderServer({ emails: gmailTrash });
    const sentMethods: string[][] = [];
    fetchSpy.mockImplementation((async (url: string, init: RequestInit) => {
      sentMethods.push(JSON.parse(init.body as string).methodCalls.map((c: [string]) => c[0]));
      return allowing.handler(url, init);
    }) as never);
    const done = await client.emptyMailbox('l_TRASH', undefined, { keepOtherFolders: false });
    expect(done).toBe(2);
    expect(sentMethods).toEqual([['Email/query'], ['Email/set']]);
    expect(allowing.setCalls).toEqual([{ accountId: 'acct-1', destroy: ['m_1', 'm_2'] }]);
    expect(allowing.emails.size).toBe(0);
  });
});

describe('JMAPClient.moveMailboxContents', () => {
  it('moves every email of a mailbox larger than one batch into the target', async () => {
    const client = await connectedClient();
    const server = makeFolderServer({ emails: singleEmails(1200) });
    fetchSpy.mockImplementation(server.handler as never);

    const moved = await client.moveMailboxContents('mailbox-1', 'trash-1');

    expect(moved).toBe(1200);
    expect(server.inMailbox('mailbox-1')).toHaveLength(0);
    expect(server.inMailbox('trash-1')).toHaveLength(1200);
    expect(server.queryBatchSizes).toEqual([500, 500, 200]);
    expect(server.updates[0]['email-0']).toEqual({ mailboxIds: { 'trash-1': true } });
  });

  it('marks the moved emails read when asked, without touching shared messages', async () => {
    const client = await connectedClient();
    const server = makeFolderServer({ emails: mixedEmails(3, 2, 'mailbox-1', 'other-box') });
    fetchSpy.mockImplementation(server.handler as never);

    const moved = await client.moveMailboxContents('mailbox-1', 'trash-1', undefined, true);

    expect(moved).toBe(5);
    expect(server.inMailbox('mailbox-1')).toHaveLength(0);
    expect(server.inMailbox('trash-1')).toHaveLength(3);
    expect(server.inMailbox('other-box')).toHaveLength(2);
    expect(server.emails.get('email-0')?.keywords).toEqual({ $seen: true });
    expect(server.emails.get('shared-0')?.keywords).toEqual({});
    expect(server.emails.get('shared-0')?.mailboxIds).toEqual({ 'other-box': true });
  });

  it('stops and reports it when the server refuses the move', async () => {
    const client = await connectedClient();
    const server = makeFolderServer({ emails: singleEmails(1200), failAllWrites: true });
    fetchSpy.mockImplementation(server.handler as never);

    await expect(client.moveMailboxContents('mailbox-1', 'trash-1')).rejects.toThrow();
    expect(server.queryBatchSizes).toEqual([500]);
  });

  // #1785, as Empty Trash does since #1773: one refused message keeps only itself.
  it('moves the rest past a message the server refuses, and reports what moved', async () => {
    const client = await connectedClient();
    const server = makeFolderServer({ emails: singleEmails(1200), refuseIds: ['email-0'] });
    fetchSpy.mockImplementation(server.handler as never);

    const error = await client.moveMailboxContents('mailbox-1', 'trash-1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(IncompleteDeleteError);
    const partial = error as IncompleteDeleteError;
    expect(partial.destroyedIds).toHaveLength(1199);
    expect(partial.destroyedIds).not.toContain('email-0');
    expect(Object.keys(partial.notDestroyed)).toEqual(['email-0']);
    expect(server.inMailbox('mailbox-1')).toHaveLength(1);
    expect(server.inMailbox('trash-1')).toHaveLength(1199);
  });

  it('returns zero after one request for an already empty mailbox', async () => {
    const client = await connectedClient();
    const server = makeFolderServer({ emails: [] });
    fetchSpy.mockImplementation(server.handler as never);

    const moved = await client.moveMailboxContents('mailbox-1', 'trash-1');

    expect(moved).toBe(0);
    expect(server.queryBatchSizes).toEqual([0]);
    expect(server.updates).toEqual([]);
  });

  it('moves labelled messages directly to Trash without Email/get or ifInState when keepOtherFolders is false (All Mail / Gmail)', async () => {
    const client = await connectedClient();
    const server = makeFolderServer({
      emails: [
        { id: 'm_1', mailboxIds: { all: true, l_Label_1: true, l_CATEGORY_PROMOTIONS: true }, keywords: {} },
        { id: 'm_2', mailboxIds: { all: true, l_Label_1: true, l_INBOX: true }, keywords: {} },
      ],
    });
    const sentMethods: string[][] = [];
    fetchSpy.mockImplementation((async (url: string, init: RequestInit) => {
      sentMethods.push(JSON.parse(init.body as string).methodCalls.map((c: [string]) => c[0]));
      return server.handler(url, init);
    }) as never);

    const moved = await client.moveMailboxContents('l_Label_1', 'l_TRASH', undefined, false, { keepOtherFolders: false });

    expect(moved).toBe(2);
    expect(sentMethods).toEqual([['Email/query'], ['Email/set']]);
    expect(server.setCalls).toEqual([{
      accountId: 'acct-1',
      update: {
        m_1: { mailboxIds: { l_TRASH: true } },
        m_2: { mailboxIds: { l_TRASH: true } },
      },
    }]);
    expect(server.inMailbox('l_TRASH')).toHaveLength(2);
  });
});
