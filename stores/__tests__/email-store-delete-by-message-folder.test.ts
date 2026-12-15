import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '@/lib/jmap/client';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { emailKeyFor } from '@/lib/thread-utils';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { useAuthStore } from '../auth-store';
import { useEmailStore } from '../email-store';
import { useSettingsStore } from '../settings-store';
import { deleteMessages } from '@/lib/delete-messages';
import { useToastStore } from '../toast-store';
import { createTranslator } from 'use-intl/core';
import { loadCatalog } from '@/i18n/catalog';

// A delete destroys a message only when the message is itself in Trash (or
// in Junk with "Permanently delete spam" on). The list being Trash decided it
// before: in Trash, with the search's Folder set to "All folders", a
// conversation row held the Inbox, Sent and Trash copies, and Delete
// destroyed them all with no Undo. Through the real store action and the
// client's real requests.

type Args = { server?: string; accountId: string; destroy?: string[]; update?: Record<string, { mailboxIds?: Record<string, boolean> }> };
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

// The group account's folders as its server names them (raw ids).
const GROUP_RAW: Mailbox[] = [];
let client: JMAPClient;
let sets: Args[];
// The server refuses every destroy.
let refuseDestroy = false;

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
  refuseDestroy = false;
  client = JMAPClient.withBearer(SERVER, 'synthetic', 'me@example.invalid');
  Object.assign(client, { accountId: 'c', apiUrl: `${SERVER}/jmap` });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { methodCalls: [string, Args, string][] };
    const methodResponses = body.methodCalls.map(([method, args, tag]) => {
      if (method === 'Mailbox/get') return [method, { accountId: args.accountId, list: args.accountId === 'd' ? GROUP_RAW : useEmailStore.getState().mailboxes }, tag];
      if (method === 'Email/set') {
        sets.push({ ...args, server: new URL(url).origin });
        if (refuseDestroy && args.destroy) {
          return [method, { accountId: args.accountId, notDestroyed: Object.fromEntries(args.destroy.map((id) => [id, { type: 'forbidden', description: 'Not allowed' }])) }, tag];
        }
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

  it('never takes a shared account\'s Trash in the sidebar for the own account\'s', async () => {
    // A group's Trash shown among the own folders, whose server id is the
    // own "work" folder's.
    const groupTrash = { ...folder('d:work', 'trash'), accountId: 'd', isShared: true, originalId: 'work' } as Mailbox;
    useEmailStore.setState({ mailboxes: [...FOLDERS, groupTrash] } as never);
    view('work', [message('at-work', 'work')]);
    await useEmailStore.getState().batchDelete(client);
    expect(destroyed()).toEqual([]);
    expect(trashed()).toEqual(['at-work']);
  });
});

describe('a message in Trash or Junk and in another folder too', () => {
  const both = () => ({ ...message('both', 'trash'), mailboxIds: { trash: true, inbox: true } } as Email);
  const takenOut = () => sets.flatMap((s) => Object.entries(s.update ?? {}).filter(([, patch]) => (patch as Record<string, unknown>)['mailboxIds/trash'] === null).map(([id]) => id)).sort();

  it('deleted in Trash: leaves Trash and stays in the Inbox, never destroyed', async () => {
    view('trash', [both(), message('only', 'trash')]);
    await useEmailStore.getState().batchDelete(client);
    expect(destroyed()).toEqual(['only']);
    expect(takenOut()).toEqual(['both']);
    expect(trashed()).toEqual([]);
    expect(useEmailStore.getState().emails).toEqual([]);
  });

  it('deleted in the Inbox: moved to Trash as any other', async () => {
    view('inbox', [both()]);
    await useEmailStore.getState().batchDelete(client);
    expect(destroyed()).toEqual([]);
    expect(takenOut()).toEqual([]);
    expect(trashed()).toEqual(['both']);
  });

  it('the reader takes it out of the Trash on screen only', async () => {
    const opened = both();
    view('trash', [opened]);
    useEmailStore.setState({ selectedEmail: opened, selectedEmailKeys: new Set() });
    await useEmailStore.getState().deleteEmail(client, 'both', true, emailKeyFor(opened));
    expect(destroyed()).toEqual([]);
    expect(takenOut()).toEqual(['both']);
  });

  it('read outside the list (a conversation message, a Pro tab): taken out of Trash, not destroyed', async () => {
    view('trash', []);
    useEmailStore.setState({ selectedEmailKeys: new Set() });
    const outside = both();
    // Its caller browses Trash and asks for the destroy.
    await useEmailStore.getState().deleteEmail(client, 'both', true, undefined, { clientAccountId: 'me', accountId: undefined, email: outside });
    expect(destroyed()).toEqual([]);
    expect(takenOut()).toEqual(['both']);
  });

  it('read outside the list and only in Trash: destroyed', async () => {
    view('trash', []);
    useEmailStore.setState({ selectedEmailKeys: new Set() });
    await useEmailStore.getState().deleteEmail(client, 'gone', true, undefined, { clientAccountId: 'me', accountId: undefined, email: message('gone', 'trash') });
    expect(destroyed()).toEqual(['gone']);
  });

  // "All Trash" selects a folder id that names no folder: the Trash on screen
  // is each message's own. The message lost the Inbox and stayed in Trash.
  const unified = (role: 'trash' | 'junk', emails: Email[]) => {
    useEmailStore.setState({
      isUnifiedView: true, unifiedRole: role, selectedMailbox: `__unified_${role}__`, accountMailboxes: { 'me|c': FOLDERS },
      emails, selectedEmailKeys: new Set(emails.map(emailKeyFor)), searchQuery: '', searchMailboxId: '',
    } as never);
  };
  const stamped = (e: Email) => ({ ...e, sourceClientAccountId: 'me', sourceAccountId: 'c' } as Email);

  it('deleted in the unified Trash: leaves its own Trash and keeps the Inbox', async () => {
    unified('trash', [stamped(both())]);
    await useEmailStore.getState().batchDelete(client);
    expect(destroyed()).toEqual([]);
    expect(trashed()).toEqual([]);
    expect(takenOut()).toEqual(['both']);
  });

  it('deleted alone in the unified Trash: leaves its own Trash and keeps the Inbox', async () => {
    const row = stamped(both());
    unified('trash', [row]);
    useEmailStore.setState({ selectedEmailKeys: new Set() });
    await useEmailStore.getState().deleteEmail(client, 'both', false, emailKeyFor(row));
    expect(destroyed()).toEqual([]);
    expect(trashed()).toEqual([]);
    expect(takenOut()).toEqual(['both']);
  });

  it('deleted in the unified Junk with "Permanently delete spam": leaves its own Junk', async () => {
    useSettingsStore.setState({ permanentlyDeleteJunk: true } as never);
    unified('junk', [stamped({ ...message('spam', 'junk'), mailboxIds: { junk: true, inbox: true } } as Email)]);
    await useEmailStore.getState().batchDelete(client);
    expect(destroyed()).toEqual([]);
    expect(sets.some((s) => (s.update?.spam as Record<string, unknown> | undefined)?.['mailboxIds/junk'] === null)).toBe(true);
  });

  // Read in a tab opened from a search while another folder is browsed: the
  // first of its folders in the account's list used to decide.
  it.each([['Inbox first', ['inbox', 'trash']], ['Trash first', ['trash', 'inbox']]])(
    'read outside the list while a folder it is not in is browsed: moved to Trash (%s)', async (_name, order) => {
      const ordered = [...order.map((id) => FOLDERS.find((f) => f.id === id)!), ...FOLDERS.filter((f) => !order.includes(f.id))];
      useEmailStore.setState({ mailboxes: ordered } as never);
      view('work', []);
      useEmailStore.setState({ selectedEmailKeys: new Set() });
      await useEmailStore.getState().deleteEmail(client, 'both', true, undefined, { clientAccountId: 'me', accountId: undefined, email: both() });
      expect(destroyed()).toEqual([]);
      expect(takenOut()).toEqual([]);
      expect(trashed()).toEqual(['both']);
    },
  );
});

// The question is asked by where each message is then; the delete runs
// after it. A message moved to Trash on another device while the question
// ("It moves to the trash") was open was destroyed.
describe('a question open while a message reaches Trash', () => {
  const intoTrash = () => useEmailStore.setState((state) => ({
    emails: state.emails.map((e) => ({ ...e, mailboxIds: { trash: true } })),
  }));

  it('the batch delete moves it as the question said, never destroys it', async () => {
    view('inbox', [message('moved-meanwhile', 'inbox')]);
    await deleteMessages({
      client, disableThreading: true, undo: { undo: 'undo', undone: 'undone' } as never,
      t: ((key: string) => key) as never, tRemove: ((key: string) => key) as never,
      confirm: async () => { intoTrash(); return true; },
    });
    expect(destroyed()).toEqual([]);
  });

  it('the single delete moves it as the question said, never destroys it', async () => {
    const opened = message('moved-meanwhile', 'inbox');
    view('inbox', [opened]);
    intoTrash();
    // Its question said "moves to the trash" (forceDelete false).
    await useEmailStore.getState().deleteEmail(client, 'moved-meanwhile', false, emailKeyFor(opened));
    expect(destroyed()).toEqual([]);
  });

  it('destroys what the question said it would', async () => {
    view('trash', [message('in-trash', 'trash')]);
    await deleteMessages({
      client, disableThreading: true, undo: { undo: 'undo', undone: 'undone' } as never,
      t: ((key: string) => key) as never, tRemove: ((key: string) => key) as never,
      confirm: async () => true,
    });
    expect(destroyed()).toEqual(['in-trash']);
  });
});

// Taken out of the Trash on screen, a message stays in its other folder: the
// question and the toast said "moves to the trash" and "Moved to Trash".
// The Trash's counters lost nothing until the next folder refresh.
// Two logins on two servers that reuse ids (Stalwart's short ids): both
// accounts are "c". With the second login browsed in the sidebar, "All Trash"
// sent the first login's take-out to the second server.
describe('two logins whose ids repeat', () => {
  const OTHER = 'https://other.example.invalid';
  let other: JMAPClient;
  beforeEach(() => {
    other = JMAPClient.withBearer(OTHER, 'synthetic', 'you@example.invalid');
    Object.assign(other, { accountId: 'c', apiUrl: `${OTHER}/jmap` });
    useAuthStore.setState({ getClientForAccount: (id: string) => (id === 'other' ? other : client) } as never);
  });
  const both = (id: string, login: string) => ({
    ...message(id, 'trash'), threadId: id, mailboxIds: { trash: true, inbox: true }, sourceClientAccountId: login, sourceAccountId: 'c',
  } as Email);
  const outBy = () => sets.flatMap((s) => Object.entries(s.update ?? {})
    .filter(([, patch]) => (patch as Record<string, unknown>)['mailboxIds/trash'] === null)
    .map(([id]) => `${s.server}:${id}`)).sort();

  it('in All Trash, sends each take-out to the message\'s own login, whatever login is browsed', async () => {
    const rows = [both('x', 'me'), both('y', 'other')];
    useEmailStore.setState({
      viewingAccountId: 'other', isUnifiedView: true, unifiedRole: 'trash', selectedMailbox: '__unified_trash__',
      accountMailboxes: { 'me|c': FOLDERS, 'other|c': FOLDERS, other: FOLDERS },
      emails: rows, selectedEmailKeys: new Set(rows.map(emailKeyFor)), searchQuery: '', searchMailboxId: '',
    } as never);
    await useEmailStore.getState().batchDelete(client);
    expect(outBy()).toEqual([`${SERVER}:x`, `${OTHER}:y`].sort());
    expect(destroyed()).toEqual([]);
  });

  it.each([['batch', false], ['single', true]])('browsing the second login\'s Trash, counts the message out of that login\'s Trash (%s)', async (_name, single) => {
    const counted = (total: number) => FOLDERS.map((f) => (f.id === 'trash' ? { ...f, totalEmails: total, unreadEmails: 0, totalThreads: total, unreadThreads: 0 } : f));
    const row = { ...message('z', 'trash'), threadId: 'z', mailboxIds: { trash: true, inbox: true } } as Email;
    useEmailStore.setState({
      viewingAccountId: 'other', selectedMailbox: 'trash', mailboxes: counted(5), accountMailboxes: { other: counted(5) },
      emails: [row], selectedEmailKeys: new Set([emailKeyFor(row)]), searchQuery: '', searchMailboxId: '',
    } as never);
    if (single) {
      useEmailStore.setState({ selectedEmailKeys: new Set() });
      await useEmailStore.getState().deleteEmail(client, 'z', false, emailKeyFor(row));
    } else {
      await useEmailStore.getState().batchDelete(client);
    }
    expect(outBy()).toEqual([`${OTHER}:z`]);
    const trashOf = (list: Mailbox[]) => list.find((f) => f.id === 'trash')!.totalEmails;
    expect(trashOf(useEmailStore.getState().accountMailboxes.other)).toBe(4);
    expect(trashOf(useEmailStore.getState().mailboxes)).toBe(5);
  });
});

describe('the counters after a message leaves the Trash', () => {
  const counted = () => FOLDERS.map((f) => (f.id === 'trash' ? { ...f, totalEmails: 5, unreadEmails: 1, totalThreads: 5, unreadThreads: 1 } : { ...f, totalEmails: 3, unreadEmails: 1, totalThreads: 3, unreadThreads: 1 }));
  const unread = (id: string) => ({ ...message(id, 'trash'), threadId: id, keywords: {}, mailboxIds: { trash: true, inbox: true } } as Email);
  const count = (id: string) => { const f = useEmailStore.getState().mailboxes.find((m) => m.id === id)!; return [f.totalEmails, f.unreadEmails]; };

  it('the batch takes it out of the Trash counts only', async () => {
    view('trash', [unread('a')]);
    useEmailStore.setState({ mailboxes: counted() } as never);
    await useEmailStore.getState().batchDelete(client);
    expect(count('trash')).toEqual([4, 0]);
    expect(count('inbox')).toEqual([3, 1]);
  });

  it('the single delete takes it out of the Trash counts only', async () => {
    const row = unread('a');
    view('trash', [row]);
    useEmailStore.setState({ mailboxes: counted(), selectedEmailKeys: new Set() } as never);
    await useEmailStore.getState().deleteEmail(client, 'a', false, emailKeyFor(row));
    expect(count('trash')).toEqual([4, 0]);
    expect(count('inbox')).toEqual([3, 1]);
  });
});

// With the real catalogs: a key the catalog gets wrong (a second
// notifications.removed_from_folder further down won) draws as its path.
describe.each(['en', 'de'])('what the question and the toast say about a message leaving the Trash (%s)', (locale) => {
  const both = (id: string) => ({ ...message(id, 'trash'), mailboxIds: { trash: true, inbox: true } } as Email);
  const run = async (emails: Email[], oneConversation = false) => {
    useToastStore.setState({ toasts: [] });
    useSettingsStore.setState({ confirmBulkDelete: true, confirmDelete: true } as never);
    view('trash', emails);
    const messages = await loadCatalog(locale);
    // As IntlProvider draws a key it can't format: its path.
    const make = (namespace?: string) => createTranslator({
      locale, messages, namespace: namespace as never, onError: () => {},
      getMessageFallback: ({ namespace: ns, key }) => (ns ? `${ns}.${key}` : key),
    }) as unknown as (key: string, values?: Record<string, unknown>) => string;
    const asked: { title: string; message: string }[] = [];
    await deleteMessages({
      client, disableThreading: true, oneConversation, undo: { undo: 'undo', undone: 'undone' } as never, t: make() as never, tRemove: make('remove_questions') as never,
      confirm: async (question) => { asked.push(question as never); return true; },
    });
    return { asked, toasts: useToastStore.getState().toasts, expect: make() };
  };
  const isWords = (text: string | undefined) => !!text && !/\b(notifications|remove_questions)\./.test(text);

  it('says it leaves the Trash and stays in its other folder, naming the Trash as the sidebar does', async () => {
    const { asked, toasts, expect: t } = await run([both('a'), both('b')]);
    // The server names it "trash"; the sidebar shows the role's own name.
    const trash = t('sidebar.mailboxes.trash');
    expect(trash).not.toBe('trash');
    expect(asked[0].message).toContain(t('remove_questions.leave_line', { count: 2, folder: trash }));
    const title = t('notifications.left_folder', { count: 2, folder: trash });
    expect(isWords(title)).toBe(true);
    expect(title).toContain(trash);
    expect(toasts.map((toast) => toast.title)).toContain(title);
    expect(toasts.every((toast) => isWords(toast.title))).toBe(true);
  });

  it('says both when some move to the Trash and some leave it', async () => {
    const { asked, toasts, expect: t } = await run([both('a'), message('c', 'inbox')]);
    expect(asked[0].message).toContain(t('remove_questions.leave_line', { count: 1, folder: t('sidebar.mailboxes.trash') }));
    const line = t('notifications.left_folder', { count: 1, folder: t('sidebar.mailboxes.trash') });
    expect(isWords(line)).toBe(true);
    expect(toasts.some((toast) => toast.message?.includes(line))).toBe(true);
    expect(toasts.every((toast) => isWords(toast.title) && (toast.message === undefined || isWords(toast.message)))).toBe(true);
  });

  // A conversation row whose messages all leave the Trash was asked "Its
  // messages move to the trash." and then that they leave it.
  it('asks about a conversation whose messages all leave the Trash as that only', async () => {
    const { asked, expect: t } = await run([{ ...both('a'), threadId: 'tc' } as Email, { ...both('b'), threadId: 'tc' } as Email], true);
    expect(asked[0].message).toBe(t('remove_questions.leave_line', { count: 2, folder: t('sidebar.mailboxes.trash') }));
    expect(asked[0].message).not.toContain(t('remove_questions.delete_conversation_message', { count: 1 }));
  });
});

describe('a delete that destroys some and moves others', () => {
  const mixed = () => [message('in-trash', 'trash'), message('in-inbox', 'inbox')];

  // The destroy goes first; a plugin that stops the take-out after it
  // leaves the destroy done and the copy in Trash and the Inbox.
  it('destroys first, then stops when a plugin vetoes the take-out', async () => {
    emailHooks.onBeforeEmailDelete.register('veto', ({ permanent }) => permanent);
    view('trash', [message('only', 'trash'), { ...message('both', 'trash'), mailboxIds: { trash: true, inbox: true } } as Email]);
    expect(await useEmailStore.getState().batchDelete(client)).toBe(false);
    expect(destroyed()).toEqual(['only']);
    expect(sets.filter((s) => s.update)).toEqual([]);
    expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['both']);
  });

  it('moves nothing when a plugin stops the destroy', async () => {
    emailHooks.onBeforeEmailDelete.register('veto', ({ permanent }) => !permanent);
    view('trash', mixed());
    expect(await useEmailStore.getState().batchDelete(client)).toBe(false);
    expect(sets).toEqual([]);
    expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['in-trash', 'in-inbox']);
  });

  it('moves nothing when the server refuses the destroy, and says why', async () => {
    refuseDestroy = true;
    view('trash', mixed());
    expect(await useEmailStore.getState().batchDelete(client)).toBe(false);
    expect(trashed()).toEqual([]);
    expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['in-trash', 'in-inbox']);
    expect(useEmailStore.getState().error).toBeTruthy();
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
  const pick = <T,>(next: () => number, list: readonly T[]) => list[Math.floor(next() * list.length)];

  // A second account (a group's), reached through the same login, whose
  // folders' server ids repeat the own account's: its Inbox's raw id is
  // "trash". A message of it judged against the own account's Trash is never
  // destroyed.
  const groupFolder = (raw: string, role: string | undefined): Mailbox => ({
    ...folder(`d:${raw}`, role), accountId: 'd', isShared: true, originalId: raw,
  } as Mailbox);
  const GROUP = [groupFolder('trash', 'inbox'), groupFolder('inbox', 'sent'), groupFolder('djunk', 'junk'), groupFolder('dtrash', 'trash')];
  GROUP_RAW.splice(0, GROUP_RAW.length, ...GROUP.map((f) => ({ ...f, id: f.originalId!, originalId: undefined }) as Mailbox));
  const OWN_WHERE = ['inbox', 'sent', 'drafts', 'junk', 'trash', 'work'];
  const GROUP_WHERE = ['trash', 'inbox', 'djunk', 'dtrash'];
  // Without a Trash role: a folder only named like one.
  const NO_TRASH_ROLE = FOLDERS.map((f) => (f.role === 'trash' ? { ...f, name: 'Deleted Items', role: undefined } : f));

  /** What the rule says, worked out apart from the app's code. */
  function destroys(email: Email, ownFolders: Mailbox[], settings: { deleteAction: string; permanentlyDeleteJunk: boolean }): boolean {
    if (settings.deleteAction === 'permanent') return true;
    const own = email.sourceAccountId === 'd' ? GROUP : ownFolders;
    const raw = (f: Mailbox) => f.originalId ?? f.id;
    const destroying = new Set(own.filter((f) => f.role === 'trash' || (settings.permanentlyDeleteJunk && f.role === 'junk')).map(raw));
    const ids = Object.keys(email.mailboxIds);
    return ids.length > 0 && ids.every((id) => destroying.has(id));
  }

  it.each([
    ['own Trash by role', 3, FOLDERS],
    ['no Trash role', 5, NO_TRASH_ROLE],
  ] as const)('destroys exactly the messages whose every folder is their own account\'s Trash or Junk, and takes out or moves the rest (%s)', async (_name, seed, ownFolders) => {
    const next = random(seed);
    for (let round = 0; round < 80; round++) {
      sets = [];
      const settings = { deleteAction: pick(next, ['trash', 'trash-and-read', 'permanent']), permanentlyDeleteJunk: next() < 0.5 };
      useSettingsStore.setState(settings as never);
      const size = 1 + Math.floor(next() * 6);
      // The list: one of the own folders, or every account's Trash or Junk.
      const selected = pick(next, [...ownFolders.map((f) => f.id), '__unified_trash__', '__unified_junk__']);
      const unifiedView = selected === '__unified_trash__' ? 'trash' : selected === '__unified_junk__' ? 'junk' : null;
      useEmailStore.setState({ mailboxes: ownFolders, accountMailboxes: { 'me|d': GROUP, 'me|c': ownFolders } } as never);
      const emails = Array.from({ length: size }, (_, i) => {
        const group = next() < 0.4;
        const where = group ? GROUP_WHERE : OWN_WHERE;
        const count = 1 + Math.floor(next() * 3);
        const mailboxIds = Object.fromEntries(Array.from({ length: count }, () => [pick(next, where), true]));
        // Each its own conversation: the decision is per message, never the
        // conversation rule's (which keeps drafts out of a whole ticked row).
        return {
          ...message(`m${round}-${i}`, 'inbox'), threadId: `t${round}-${i}`, mailboxIds,
          ...(group ? { sourceClientAccountId: 'me', sourceAccountId: 'd' } : unifiedView ? { sourceClientAccountId: 'me', sourceAccountId: 'c' } : {}),
        } as Email;
      });
      if (unifiedView) {
        useEmailStore.setState({
          isUnifiedView: true, unifiedRole: unifiedView, selectedMailbox: selected,
          emails, selectedEmailKeys: new Set(emails.map(emailKeyFor)), searchQuery: '', searchMailboxId: '',
        } as never);
      } else {
        useEmailStore.setState({ isUnifiedView: false, unifiedRole: null } as never);
        view(selected, emails);
      }
      await useEmailStore.getState().batchDelete(client);
      // What happens to each: destroyed, taken out of the Trash or Junk on
      // screen (its own, in a unified view), or moved to its account's Trash.
      const raw = (f: Mailbox) => f.originalId ?? f.id;
      const expected = emails.map((e) => {
        const acc = e.sourceAccountId === 'd' ? 'd' : 'c';
        if (destroys(e, ownFolders, settings)) return `${acc}:${e.id}:destroyed`;
        const own = acc === 'd' ? GROUP : ownFolders;
        const ids = Object.keys(e.mailboxIds);
        const shown = unifiedView
          ? own.find((f) => f.role === unifiedView && e.mailboxIds[raw(f)])
          : acc === 'c' ? own.find((f) => f.id === selected && e.mailboxIds[raw(f)]) : undefined;
        if (settings.deleteAction !== 'permanent' && shown && ids.length > 1 && (shown.role === 'trash' || (shown.role === 'junk' && settings.permanentlyDeleteJunk))) return `${acc}:${e.id}:out:${raw(shown)}`;
        return `${acc}:${e.id}:trash`;
      }).sort();
      const got = sets.flatMap((s) => [
        ...(s.destroy ?? []).map((id) => `${s.accountId}:${id}:destroyed`),
        ...Object.entries(s.update ?? {}).flatMap(([id, patch]) => {
          const p = patch as Record<string, unknown>;
          const out = Object.keys(p).filter((k) => k.startsWith('mailboxIds/') && p[k] === null).map((k) => `${s.accountId}:${id}:out:${k.slice('mailboxIds/'.length)}`);
          const to = p.mailboxIds as Record<string, boolean> | undefined;
          return [...out, ...(to && (to.trash || to.dtrash) ? [`${s.accountId}:${id}:trash`] : [])];
        }),
      ]).sort();
      expect(got, `round ${round} ${selected} (${JSON.stringify(settings)}): ${JSON.stringify(emails.map((e) => [e.sourceAccountId ?? 'c', Object.keys(e.mailboxIds)]))}`).toEqual(expected);
    }
  });
});
