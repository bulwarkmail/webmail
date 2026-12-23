import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MailboxRights } from '../types';
import { JMAPClient } from '../client';

// Who reads the notes of a team mailbox: the notes folder follows its Inbox.

const TEAM = 'team';
const READ = { mayReadItems: true, maySetSeen: true, mayAddItems: false } as MailboxRights;
const WRITE = { mayReadItems: true, maySetSeen: true, mayAddItems: true } as MailboxRights;

const SESSION = {
  capabilities: { 'urn:ietf:params:jmap:core': {} },
  accounts: { me: { name: 'me', isPersonal: true, accountCapabilities: { 'urn:ietf:params:jmap:mail': {} } } },
  primaryAccounts: { 'urn:ietf:params:jmap:mail': 'me' },
  apiUrl: 'https://mail.example.com/jmap/', downloadUrl: '', uploadUrl: '', eventSourceUrl: '',
};

type Shares = Record<string, MailboxRights> | null;

describe('sharing of the team notes folder', () => {
  let folders: Record<string, Shares | undefined>;
  let refuse: Record<string, { type: string; description?: string }>;
  let methods: string[];
  let client: JMAPClient;

  beforeEach(async () => {
    folders = {};
    refuse = {};
    methods = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      if (!init?.body) return new Response(JSON.stringify(SESSION), { headers: { 'Content-Type': 'application/json' } });
      const { methodCalls } = JSON.parse(String(init.body)) as { methodCalls: [string, Record<string, never>, string][] };
      const methodResponses = methodCalls.map(([method, args, id]) => {
        methods.push(method);
        if (method === 'Mailbox/get') {
          const ids = args.ids as string[];
          return [method, { list: ids.filter((f) => f in folders).map((f) => ({ id: f, shareWith: folders[f] })) }, id];
        }
        const updated: Record<string, null> = {};
        const notUpdated: Record<string, unknown> = {};
        for (const [folder, patch] of Object.entries(args.update as Record<string, Record<string, MailboxRights | null>>)) {
          const reason = refuse[folder] ?? (folder in folders ? null : { type: 'notFound' });
          if (reason) { notUpdated[folder] = reason; continue; }
          const shares = { ...folders[folder] };
          for (const [path, rights] of Object.entries(patch)) {
            const person = path.slice('shareWith/'.length);
            if (rights) shares[person] = rights;
            else delete shares[person];
          }
          folders[folder] = Object.keys(shares).length > 0 ? shares : null;
          updated[folder] = null;
        }
        return [method, { updated, notUpdated }, id];
      });
      return new Response(JSON.stringify({ methodResponses }), { headers: { 'Content-Type': 'application/json' } });
    });
    client = new JMAPClient('https://mail.example.com', 'me@example.com', 'pw');
    await client.connect();
    methods = [];
  });
  afterEach(() => vi.restoreAllMocks());

  it('takes the notes from someone who lost the Inbox', async () => {
    folders = { inbox: null, notes: { guest: READ } };
    await client.trimTeamNotesSharing(TEAM, 'inbox', ['notes']);
    expect(folders.notes).toBeNull();
    expect(methods).toEqual(['Mailbox/get', 'Mailbox/set']);
  });

  it('leaves no more on the notes than the Inbox gives, for that person alone', async () => {
    folders = { inbox: { guest: READ, bea: WRITE }, notes: { guest: WRITE, bea: WRITE } };
    await client.trimTeamNotesSharing(TEAM, 'inbox', ['notes']);
    expect(folders.notes).toEqual({ guest: READ, bea: WRITE });
  });

  it('gives nobody the notes, and writes nothing when the notes already give no more', async () => {
    folders = { inbox: { guest: WRITE, bea: WRITE }, notes: { bea: READ } };
    await client.trimTeamNotesSharing(TEAM, 'inbox', ['notes']);
    expect(folders.notes).toEqual({ bea: READ });
    expect(methods).toEqual(['Mailbox/get']);
  });

  it('changes nothing when the server doesn\'t say who has the Inbox', async () => {
    folders = { inbox: undefined, notes: { guest: READ } };
    await client.trimTeamNotesSharing(TEAM, 'inbox', ['notes']);
    delete folders.inbox;
    await client.trimTeamNotesSharing(TEAM, 'inbox', ['notes']);
    expect(folders.notes).toEqual({ guest: READ });
  });

  it('changes folders shared along with the Inbox in the same request', async () => {
    folders = { inbox: { guest: READ }, notes: { guest: READ } };
    await client.setMailboxShare('inbox', 'guest', null, TEAM, ['notes']);
    expect(folders).toEqual({ inbox: null, notes: null });
    await client.setMailboxShare('inbox', 'bea', WRITE, TEAM, ['notes', 'gone']);
    expect(folders).toEqual({ inbox: { bea: WRITE }, notes: { bea: WRITE } });
    expect(methods).toEqual(['Mailbox/set', 'Mailbox/set']);
  });

  it('says so when the notes can\'t be taken back', async () => {
    folders = { inbox: { guest: READ }, notes: { guest: READ } };
    refuse = { notes: { type: 'forbidden', description: 'Not allowed' } };
    await expect(client.setMailboxShare('inbox', 'guest', null, TEAM, ['notes'])).rejects.toThrow('Not allowed');
  });
});
