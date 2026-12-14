import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '../email-store';
import { useAuthStore } from '../auth-store';
import { useSettingsStore } from '../settings-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { makeClientDouble, type ClientDouble } from '@/lib/__tests__/helpers/client-double';

// "Not spam" reloads the list on screen once the server answers. When the
// user opened another folder meanwhile, that folder is the list on screen:
// the folder the action started in must not take its place.

function folder(id: string, role: string): Mailbox {
  return {
    id, name: id, role, sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
    myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true },
    isSubscribed: true, isShared: false,
  } as Mailbox;
}

function row(id: string, mailboxId: string): Email {
  return { id, threadId: `t-${id}`, subject: id, receivedAt: '2026-10-01T00:00:00Z', keywords: {}, mailboxIds: { [mailboxId]: true }, from: [], to: [], preview: '', size: 1, hasAttachment: false } as Email;
}

let client: ClientDouble;

beforeEach(() => {
  client = makeClientDouble({
    getEmails: async (mailboxId?: string) => ({ emails: [row(`${mailboxId}-mail`, mailboxId ?? '')], hasMore: false, total: 1 }),
  });
  useAuthStore.setState({ activeAccountId: 'login-a', client } as never);
  useSettingsStore.setState({ emailsPerPage: 25 } as never);
  useEmailStore.setState({
    isUnifiedView: false, unifiedRole: null, crossView: null, viewingAccountId: null, selectedKeyword: null,
    isScheduledView: false, selectedMailbox: 'junk', searchQuery: '', searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
    emails: [row('x', 'junk')], mailboxes: [folder('inbox', 'inbox'), folder('junk', 'junk')],
    spamUndoCache: new Map(), selectedEmailKeys: new Set(), listOrder: [],
  });
});

describe('undoSpam after the user opened another folder', () => {
  it('leaves the folder opened meanwhile on screen', async () => {
    let answer!: () => void;
    client.undoSpam.mockImplementation(() => new Promise<void>((resolve) => { answer = resolve; }));
    const done = useEmailStore.getState().undoSpam(client, 'x');
    await vi.waitFor(() => expect(client.undoSpam).toHaveBeenCalled());

    // The user opens the Inbox while the server works.
    useEmailStore.setState({ selectedMailbox: 'inbox' });
    await useEmailStore.getState().fetchEmails(client, 'inbox');
    expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['inbox-mail']);

    answer();
    await done;

    const state = useEmailStore.getState();
    expect({ selected: state.selectedMailbox, rows: state.emails.map((e) => e.id) })
      .toEqual({ selected: 'inbox', rows: ['inbox-mail'] });
  });
});
