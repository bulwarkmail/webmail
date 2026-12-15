import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '@/lib/jmap/client';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { emailKeyFor } from '@/lib/thread-utils';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { useAuthStore } from '../auth-store';
import { useEmailStore } from '../email-store';
import { useSettingsStore } from '../settings-store';

// A delete destroys a message only when the message is itself in Trash (or
// in Junk with "Permanently delete spam" on). The list being Trash decided it
// before: in Trash, with the search's Folder set to "All folders", a
// conversation row held the Inbox, Sent and Trash copies, and Delete
// destroyed them all with no Undo. Through the real store action and the
// client's real requests.

type Args = { accountId: string; destroy?: string[]; update?: Record<string, { mailboxIds?: Record<string, boolean> }> };
const SERVER = 'https://folders.example.invalid';

const folder = (id: string, role: string | undefined): Mailbox => ({
  id, name: id, role, accountId: 'c', isShared: false,
  totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
  myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true },
} as Mailbox);
const FOLDERS = [folder('inbox', 'inbox'), folder('sent', 'sent'), folder('drafts', 'drafts'), folder('junk', 'junk'), folder('trash', 'trash'), folder('work', undefined)];
const message = (id: string, where: string): Email => ({
  id, threadId: 't1', mailboxIds: { [where]: true }, keywords: { $seen: true },
  receivedAt: '2026-10-01T00:00:00Z', size: 1, hasAttachment: false,
} as Email);

let client: JMAPClient;
let sets: Args[];

function view(folderId: string, emails: Email[]) {
  useEmailStore.setState({
    selectedMailbox: folderId, emails, selectedEmailKeys: new Set(emails.map(emailKeyFor)),
    // The search's Folder field: "All folders", while the list stays the folder.
    searchQuery: 'plans', searchMailboxId: '',
  } as never);
}
const destroyed = () => sets.flatMap((s) => s.destroy ?? []).sort();
const trashed = () => sets.flatMap((s) => Object.entries(s.update ?? {}).filter(([, patch]) => patch.mailboxIds?.trash).map(([id]) => id)).sort();

beforeEach(() => {
  clearAllHooks();
  sets = [];
  client = JMAPClient.withBearer(SERVER, 'synthetic', 'me@example.invalid');
  Object.assign(client, { accountId: 'c', apiUrl: `${SERVER}/jmap` });
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { methodCalls: [string, Args, string][] };
    const methodResponses = body.methodCalls.map(([method, args, tag]) => {
      if (method === 'Mailbox/get') return [method, { accountId: args.accountId, list: FOLDERS }, tag];
      if (method === 'Email/set') {
        sets.push(args);
        return [method, {
          accountId: args.accountId, destroyed: args.destroy,
          updated: args.update && Object.fromEntries(Object.keys(args.update).map((id) => [id, null])),
        }, tag];
      }
      return [method, { accountId: args.accountId, list: [] }, tag];
    });
    return new Response(JSON.stringify({ methodResponses }), { status: 200 });
  }));
  useAuthStore.setState({ activeAccountId: 'me', client, getClientForAccount: () => client } as never);
  useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false } as never);
  useEmailStore.setState({
    isUnifiedView: false, unifiedRole: null, viewingAccountId: null, selectedKeyword: null, selectedEmail: null,
    mailboxes: FOLDERS, accountMailboxes: {}, threadEmailsCache: new Map(), error: null, isLoading: false,
    refreshCurrentMailbox: vi.fn().mockResolvedValue(undefined), fetchMailboxes: vi.fn().mockResolvedValue(undefined),
  } as never);
});
afterEach(() => { clearAllHooks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('a delete decides by where each message is', () => {
  it('in Trash, searching all folders: destroys the Trash copy and moves the others to Trash', async () => {
    view('trash', [message('in-inbox', 'inbox'), message('in-sent', 'sent'), message('in-trash', 'trash')]);
    await useEmailStore.getState().batchDelete(client);
    expect(destroyed()).toEqual(['in-trash']);
    expect(trashed()).toEqual(['in-inbox', 'in-sent']);
    expect(useEmailStore.getState().emails).toEqual([]);
  });

  it('destroys in Junk with "Permanently delete spam" on, and moves the rest to Trash', async () => {
    useSettingsStore.setState({ permanentlyDeleteJunk: true } as never);
    view('junk', [message('in-junk', 'junk'), message('in-inbox', 'inbox')]);
    await useEmailStore.getState().batchDelete(client);
    expect(destroyed()).toEqual(['in-junk']);
    expect(trashed()).toEqual(['in-inbox']);
  });

  it('moves Junk to Trash with the setting off', async () => {
    view('junk', [message('in-junk', 'junk'), message('in-inbox', 'inbox')]);
    await useEmailStore.getState().batchDelete(client);
    expect(destroyed()).toEqual([]);
    expect(trashed()).toEqual(['in-inbox', 'in-junk']);
  });

  it('destroys a set that is all in Trash', async () => {
    view('trash', [message('a', 'trash'), message('b', 'trash')]);
    await useEmailStore.getState().batchDelete(client);
    expect(destroyed()).toEqual(['a', 'b']);
    expect(trashed()).toEqual([]);
  });

  it('destroys nothing of a set with none in Trash, whatever the view', async () => {
    view('trash', [message('a', 'inbox'), message('b', 'work')]);
    await useEmailStore.getState().batchDelete(client);
    expect(destroyed()).toEqual([]);
    expect(trashed()).toEqual(['a', 'b']);
  });

  it('deletes named messages without the ticked rows, and leaves those ticked', async () => {
    const ticked = message('ticked', 'inbox');
    view('trash', [message('row-a', 'trash'), message('row-b', 'inbox'), ticked]);
    useEmailStore.setState({ selectedEmailKeys: new Set(['ticked']) });
    await useEmailStore.getState().batchDelete(client, new Set(['row-a', 'row-b']));
    expect(destroyed()).toEqual(['row-a']);
    expect(trashed()).toEqual(['row-b']);
    expect([...useEmailStore.getState().selectedEmailKeys]).toEqual(['ticked']);
  });

  it('the reader moves a message opened from a search in Trash to Trash, not destroys it', async () => {
    const opened = message('opened', 'inbox');
    view('trash', [opened]);
    useEmailStore.setState({ selectedEmail: opened, selectedEmailKeys: new Set() });
    // The caller's flag is the view's: the store decides by the message.
    await useEmailStore.getState().deleteEmail(client, 'opened', true, emailKeyFor(opened));
    expect(destroyed()).toEqual([]);
    expect(sets.some((s) => s.update?.opened?.mailboxIds?.trash)).toBe(true);
  });
});

describe('for any mix of folders', () => {
  // A small seeded generator, so a failure names the same mix every run.
  function random(seed: number) {
    let state = seed;
    return () => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return state / 2147483648;
    };
  }
  const WHERE = ['inbox', 'sent', 'drafts', 'junk', 'trash', 'work'];

  it.each([false, true])('no id outside Trash or Junk ever reaches the destroy call (permanently delete spam: %s)', async (junkForGood) => {
    const next = random(junkForGood ? 7 : 3);
    for (let round = 0; round < 60; round++) {
      sets = [];
      useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: junkForGood } as never);
      const size = 1 + Math.floor(next() * 6);
      const emails = Array.from({ length: size }, (_, i) => message(`m${round}-${i}`, WHERE[Math.floor(next() * WHERE.length)]));
      view(WHERE[Math.floor(next() * WHERE.length)], emails);
      await useEmailStore.getState().batchDelete(client);
      const destroyable = new Set(emails.filter((e) => e.mailboxIds.trash || (junkForGood && e.mailboxIds.junk)).map((e) => e.id));
      for (const id of destroyed()) expect(destroyable.has(id), `round ${round}: ${id}`).toBe(true);
      expect(destroyed()).toEqual([...destroyable].sort());
    }
  });
});
