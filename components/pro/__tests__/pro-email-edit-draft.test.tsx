import { act, render, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { ProTabFocusContext } from '@/hooks/use-pane-context';

/**
 * "Edit draft" on a message in a Pro folder or email tab. A draft in a group or
 * shared folder lives in that account - an undone send from the group's
 * identity goes back to the group's Drafts on Stalwart 1.0 and 0.16.23 - and
 * email ids repeat across accounts, so the composer has to know the account to
 * remove the old version there when it saves, sends or discards.
 */

const viewerProps = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));

vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: (props: Record<string, unknown>) => {
    viewerProps.current = props;
    return null;
  },
}));

vi.mock('@/components/error', () => ({
  ErrorBoundary: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
  EmailViewerErrorFallback: () => null,
}));

// A message window: the Message menu's Move to… opens the folder list there.
const popout = vi.hoisted(() => ({ value: false }));
vi.mock('@/lib/popout/window-role', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/popout/window-role')>(),
  isPopoutWindow: () => popout.value,
}));
const moveDialog = vi.hoisted(() => ({ current: null as { emails: unknown[] } | null }));
vi.mock('@/components/email/move-to-dialog', () => ({
  MoveToDialog: (props: { emails: unknown[] }) => {
    moveDialog.current = props;
    return null;
  },
}));
vi.mock('@/stores/toast-store', () => ({ toast: { error: () => {}, success: () => {} } }));
const multiAccount = vi.hoisted(() => ({
  value: { enabled: false, groups: [] as unknown[], allIdentities: [] as Array<{ id: string; email: string; name: string }> },
}));
vi.mock('@/hooks/use-pro-multi-account-identities', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/hooks/use-pro-multi-account-identities')>(),
  useProMultiAccountIdentities: () => multiAccount.value,
}));

const { openComposeTab } = vi.hoisted(() => ({ openComposeTab: vi.fn() }));

const { selectorStore } = await vi.hoisted(() => import('./helpers/selector-store'));

// userb on the 0.16.23 server is the active login.
const auth = vi.hoisted(() => ({
  state: { client: null as unknown, activeAccountId: 'userb@v016', getClientForAccount: () => undefined, getAllConnectedClients: () => new Map() },
}));
vi.mock('@/stores/auth-store', () => ({
  useAuthStore: selectorStore(auth.state),
}));
const store = vi.hoisted(() => ({ fetched: null as Record<string, unknown> | null, fetchEmailContent: vi.fn() }));
vi.mock('@/stores/email-store', () => ({
  useEmailStore: selectorStore({
    // An own-folder message is read through the store, not by account.
    fetchEmailContent: async (client: unknown, id: string) => {
      store.fetchEmailContent(client, id);
      return store.fetched ?? ({ ...DRAFT, id, mailboxIds: { d: true } });
    },
    deleteEmail: async () => {},
    markAsRead: async () => {},
    toggleStar: async () => {},
    moveToMailbox: async () => {},
    setEmailKeywordsLocal: () => {},
    mailboxes: [],
    accountMailboxes: {},
    accountSharedMailboxes: {
      'userb@v10': [{ id: 'c:d', accountId: 'c', accountName: 'team@example.org', isShared: true }],
    },
    emails: [],
    selectedEmail: null,
  }),
}));
vi.mock('@/stores/email/routing', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // Where the viewer downloads parts from; not what this file tests.
  resolveEmailBlobContext: (_get: unknown, _email: unknown, client: unknown) => ({ client }),
}));
vi.mock('@/stores/identity-store', () => ({
  useIdentityStore: selectorStore({ identities: [{ id: 'b', email: 'team@example.org', name: 'Team' }] }),
}));
vi.mock('@/stores/settings-store', () => ({ useSettingsStore: selectorStore({}) }));
vi.mock('@/stores/pro-tab-store', () => ({
  useProTabStore: selectorStore({ openComposeTab, closeTab: () => {}, updateTabTitle: () => {} }),
}));

import { emailHooks } from '@/lib/plugin-hooks';
import { ProEmailView } from '../pro-email-view';
import { resetDesktopCommands, runDesktopCommand } from '@/lib/desktop/commands';
import { mailOrigin, markOrigin } from '@/lib/mail-origin';

const DRAFT = {
  id: 'eaaaaab',
  threadId: 't1',
  mailboxIds: { 'c:d': true },
  keywords: { $draft: true, $seen: true },
  from: [{ email: 'team@example.org', name: 'Team' }],
  to: [{ email: 'bob@example.com' }],
  subject: 'Back from undo',
  bodyValues: { '1': { value: 'Hi' } },
  textBody: [{ partId: '1', type: 'text/plain' }],
  htmlBody: [{ partId: '1', type: 'text/plain' }],
  attachments: [],
};

describe('Pro email view - editing a draft', () => {
  beforeEach(() => {
    viewerProps.current = null;
    openComposeTab.mockClear();
    multiAccount.value = { enabled: false, groups: [], allIdentities: [] };
    Object.assign(auth.state, { client: null, getClientForAccount: () => undefined, getAllConnectedClients: () => new Map() });
    store.fetched = null;
    store.fetchEmailContent.mockClear();
  });

  async function openAndEdit(accountId?: string, clientAccountId?: string, draft: object = DRAFT) {
    const client = { getEmail: vi.fn().mockResolvedValue(draft), getUsername: () => 'userb@example.org', getAccountId: () => 'e' };
    render(<ProEmailView emailId="eaaaaab" client={client as never} clientAccountId={clientAccountId} accountId={accountId} onClose={vi.fn()} />);
    await waitFor(() => expect(viewerProps.current?.email).toBeTruthy());
    await (viewerProps.current!.onEditDraft as () => void)();
    return openComposeTab.mock.calls[0][0].initialData as Record<string, unknown>;
  }

  // userb is logged in to the Stalwart 0.16.23 and the 1.0 test server: the
  // same address, and account `e` on both. The composer removes the old
  // version through the login the draft was opened from.
  it('opens a draft of another login with that login and its identity', async () => {
    multiAccount.value = {
      enabled: true,
      groups: [],
      allIdentities: [
        { id: 'userb@v016::c', email: 'userb@example.org', name: 'userb' },
        { id: 'userb@v10::c', email: 'userb@example.org', name: 'userb' },
      ],
    };
    const ownDraft = { ...DRAFT, from: [{ email: 'userb@example.org', name: 'userb' }] };

    const initialData = await openAndEdit('e', 'userb@v10', ownDraft);

    expect(initialData).toMatchObject({ draftId: 'eaaaaab', draftAccountId: 'e', draftLocalAccountId: 'userb@v10', selectedIdentityId: 'userb@v10::c' });
  });

  it('opens the text and parts returned by the draft handler', async () => {
    const part = { blobId: 'part', name: 'a.txt', size: 3, type: 'text/plain' };
    const hook = emailHooks.onBeforeEditDraft.register('open', async draft => ({
      ...draft, bodyValues: { '1': { value: 'Ready' } }, attachments: [part],
    }));
    try {
      expect(await openAndEdit('c')).toMatchObject({ body: 'Ready', attachments: [part], draftAccountId: 'c' });
    } finally {
      hook.dispose();
    }
  });

  it('replaces the message that was opened, whatever id the draft handler returns', async () => {
    const hook = emailHooks.onBeforeEditDraft.register('open', async draft => ({ ...draft, id: 'another' }));
    try {
      expect(await openAndEdit('c')).toMatchObject({ draftId: 'eaaaaab', draftAccountId: 'c' });
    } finally {
      hook.dispose();
    }
  });

  it('opens a draft of a group folder with the group account', async () => {
    const initialData = await openAndEdit('c');

    expect(initialData).toMatchObject({ draftId: 'eaaaaab', draftAccountId: 'c' });
  });

  describe('in a window of its own', () => {
    async function editIn({ onOpenCompose, onClose }: { onOpenCompose: () => Promise<boolean>; onClose: () => void }) {
      const client = { getEmail: vi.fn().mockResolvedValue(DRAFT), getUsername: () => 'userb@example.org', getAccountId: () => 'e' };
      render(<ProEmailView emailId="eaaaaab" client={client as never} onOpenCompose={onOpenCompose} onClose={onClose} />);
      await waitFor(() => expect(viewerProps.current?.email).toBeTruthy());
      (viewerProps.current!.onEditDraft as () => void)();
    }

    it('leaves the message window only once the draft is on screen in the other, or it would take the draft with it', async () => {
      let show: (shown: boolean) => void = () => {};
      const onClose = vi.fn();
      const onOpenCompose = vi.fn(() => new Promise<boolean>((resolve) => { show = resolve; }));
      await editIn({ onOpenCompose, onClose });
      await waitFor(() => expect(onOpenCompose).toHaveBeenCalledTimes(1));
      expect(onClose).not.toHaveBeenCalled();
      show(true);
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    it('stays when the draft did not make it', async () => {
      const onClose = vi.fn();
      const onOpenCompose = vi.fn(async () => false);
      await editIn({ onOpenCompose, onClose });
      await waitFor(() => expect(onOpenCompose).toHaveBeenCalledTimes(1));
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(onClose).not.toHaveBeenCalled();
      expect(openComposeTab).not.toHaveBeenCalled();
    });
  });

  it('names no login when it was read through a client nobody named', async () => {
    const initialData = await openAndEdit(undefined);

    expect(initialData.draftId).toBe('eaaaaab');
    expect(initialData.draftLocalAccountId).toBeUndefined();
  });

  // The ticks in the main list are another view's: the tab's side panel doesn't get them.
  it('gives the side panel of an email tab no list selection', async () => {
    await openAndEdit(undefined);
    expect(viewerProps.current?.withListSelection).toBe(false);
  });

  // A view that names no login gives the one the message was read with, and
  // what the draft was then, or every edit would leave its old version behind.
  it('names the login the draft was read with when the view names none', async () => {
    auth.state.client = { getEmail: vi.fn(), getUsername: () => 'userb@example.org', getAccountId: () => 'e' };
    multiAccount.value = {
      enabled: true,
      groups: [],
      allIdentities: [
        { id: 'userb@v016::c', email: 'userb@example.org', name: 'userb' },
        { id: 'userb@v10::d', email: 'me@v10.example.org', name: 'Me' },
      ],
    };
    store.fetched = { ...DRAFT, blobId: 'blob-of-the-draft', from: [{ email: 'me@v10.example.org', name: 'Me' }] };

    render(<ProEmailView emailId="eaaaaab" onClose={vi.fn()} />);
    await waitFor(() => expect(viewerProps.current?.email).toBeTruthy());
    (viewerProps.current!.onEditDraft as () => void)();
    const initialData = openComposeTab.mock.calls[0][0].initialData as Record<string, unknown>;

    expect(initialData).toMatchObject({ draftLocalAccountId: 'userb@v016', draftAccountId: 'e', draftBlobId: 'blob-of-the-draft' });
    // The draft's From decides, as for a draft of unknown origin.
    expect(initialData.selectedIdentityId).toBe('userb@v10::d');
  });

  // The message says where it was read, whatever the main list shows.
  it.each([['a shared folder', 'a', 'c'], ['its own account', 'a', 'a']])('names where a draft was read from, in a view without a login of its own: %s', async (_what, own, account) => {
    const v10 = { getAccountId: () => own, getServerUrl: () => 'https://v10.example' };
    Object.assign(auth.state, {
      client: { getEmail: vi.fn(), getUsername: () => 'userb@example.org', getAccountId: () => 'e', getServerUrl: () => 'https://v016.example' },
      getClientForAccount: (id: string) => (id === 'userb@v10' ? v10 : undefined), getAllConnectedClients: () => new Map([['userb@v10', v10]]),
    });
    store.fetched = markOrigin({ ...DRAFT }, mailOrigin('https://v10.example', own, account));

    render(<ProEmailView emailId="eaaaaab" onClose={vi.fn()} />);
    await waitFor(() => expect(viewerProps.current?.email).toBeTruthy());
    (viewerProps.current!.onEditDraft as () => void)();

    expect(openComposeTab.mock.calls[0][0].initialData).toMatchObject({ draftId: 'eaaaaab', draftLocalAccountId: 'userb@v10', draftAccountId: account, composerLogin: 'userb@v10' });
  });

  // A text-only draft went to the rich editor (newlines collapsed, "<you>"
  // gone) and an HTML draft to the textarea with its tags, whichever the
  // plain-text setting said.
  it('re-opens a plain-text draft as plain text', async () => {
    const initialData = await openAndEdit(undefined, undefined, {
      ...DRAFT,
      bodyValues: { '1': { value: 'Hi <you>,\n\nsee below' } },
    });

    expect(initialData).toMatchObject({ body: 'Hi <you>,\n\nsee below', plainTextMode: true });
  });

  it('re-opens an HTML draft in the rich editor', async () => {
    const initialData = await openAndEdit(undefined, undefined, {
      ...DRAFT,
      bodyValues: { '1': { value: 'Hi' }, '2': { value: '<p>Hi <b>there</b></p>' } },
      htmlBody: [{ partId: '2', type: 'text/html' }],
    });

    expect(initialData).toMatchObject({ body: '<p>Hi <b>there</b></p>', plainTextMode: false });
  });

  it('reads a message of the login it names through that login\'s client, not through the main list', async () => {
    const client = { getEmail: vi.fn().mockResolvedValue(DRAFT), getUsername: () => 'userb@example.org', getAccountId: () => 'e' };

    render(<ProEmailView emailId="eaaaaab" client={client as never} clientAccountId="userb@v10" onClose={vi.fn()} />);
    await waitFor(() => expect(viewerProps.current?.email).toBeTruthy());

    // Its own account of that login: the view names no other.
    expect(client.getEmail).toHaveBeenCalledWith('eaaaaab', 'e', { throwOnError: true });
    expect(store.fetchEmailContent).not.toHaveBeenCalled();
    (viewerProps.current!.onEditDraft as () => void)();
    expect(openComposeTab.mock.calls[0][0].initialData).toMatchObject({ draftLocalAccountId: 'userb@v10', draftAccountId: 'e' });
  });
});

describe('Pro email view - replying and forwarding', () => {
  beforeEach(() => {
    viewerProps.current = null;
    openComposeTab.mockClear();
    store.fetched = null;
  });

  // The answered message is flagged once the reply is sent, by then perhaps
  // with another folder open that has a message with the same id.
  it.each(['onReply', 'onReplyAll', 'onForward'])('names the login and account of the message (%s)', async (action) => {
    const client = { getEmail: vi.fn().mockResolvedValue(DRAFT), getUsername: () => 'userb@example.org', getAccountId: () => 'e' };
    render(<ProEmailView emailId="eaaaaab" client={client as never} clientAccountId="userb@v10" accountId="c" onClose={vi.fn()} />);
    await waitFor(() => expect(viewerProps.current?.email).toBeTruthy());

    (viewerProps.current![action] as () => void)();

    expect(openComposeTab.mock.calls[0][0]).toMatchObject({
      replyTo: { sharedMailboxEmail: 'team@example.org' },
      sourceEmailId: 'eaaaaab',
      sourceEmailSource: { clientAccountId: 'userb@v10', accountId: 'c' },
    });
  });

  it('names the active login for a message read through it', async () => {
    auth.state.client = { getEmail: vi.fn(), getUsername: () => 'userb@example.org', getAccountId: () => 'e' };
    render(<ProEmailView emailId="eaaaaab" onClose={vi.fn()} />);
    await waitFor(() => expect(viewerProps.current?.email).toBeTruthy());

    (viewerProps.current!.onReply as () => void)();

    expect(openComposeTab.mock.calls[0][0].sourceEmailSource).toEqual({ clientAccountId: 'userb@v016', accountId: undefined });
  });
});

describe('Pro email view - keyboard', () => {
  const client = { getEmail: vi.fn().mockResolvedValue(DRAFT), getUsername: () => 'userb@example.org', getAccountId: () => 'e' };
  const press = (key: string, code: string) => document.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true }));

  beforeEach(() => {
    viewerProps.current = null;
    openComposeTab.mockClear();
  });

  it('replies on r while its tab is in front', async () => {
    render(
      <ProTabFocusContext.Provider value={true}>
        <ProEmailView emailId="eaaaaab" client={client as never} clientAccountId="userb@v10" onClose={vi.fn()} />
      </ProTabFocusContext.Provider>,
    );
    await waitFor(() => expect(viewerProps.current?.email).toBeTruthy());
    press('r', 'KeyR');
    expect(openComposeTab).toHaveBeenCalledTimes(1);
    expect(openComposeTab.mock.calls[0][0]).toMatchObject({ mode: 'reply', sourceEmailId: 'eaaaaab' });
  });

  it('does nothing on r in a tab behind others', async () => {
    render(
      <ProTabFocusContext.Provider value={false}>
        <ProEmailView emailId="eaaaaab" client={client as never} clientAccountId="userb@v10" onClose={vi.fn()} />
      </ProTabFocusContext.Provider>,
    );
    await waitFor(() => expect(viewerProps.current?.email).toBeTruthy());
    press('r', 'KeyR');
    expect(openComposeTab).not.toHaveBeenCalled();
  });
});

describe('Message > Move to… in a message window', () => {
  it('opens the folder list for the message on screen', async () => {
    popout.value = true;
    window.bulwarkDesktop = { version: 1, platform: 'win32', menu: { setState: vi.fn() } } as never;
    try {
      const client = { getEmail: vi.fn().mockResolvedValue(DRAFT), getUsername: () => 'userb@example.org', getAccountId: () => 'e' };
      render(<ProEmailView emailId="eaaaaab" client={client as never} onClose={vi.fn()} />);
      await waitFor(() => expect(viewerProps.current?.email).toBeTruthy());
      expect(moveDialog.current?.emails ?? []).toEqual([]);
      act(() => {
        expect(runDesktopCommand('message.move')).toBe(true);
      });
      await waitFor(() => expect(moveDialog.current?.emails?.[0]).toMatchObject({ id: 'eaaaaab' }));
    } finally {
      popout.value = false;
      window.bulwarkDesktop = undefined;
      resetDesktopCommands();
    }
  });
});
