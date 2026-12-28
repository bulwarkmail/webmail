import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import type { Email } from '@/lib/jmap/types';
import { ProTabFocusContext } from '@/hooks/use-pane-context';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { resetConfirmedGroups, useConfirmedGroups } from '@/lib/plugin-sandbox/account-kind';
import { useEmailStore } from '@/stores/email-store';
import { useIdentityStore } from '@/stores/identity-store';
import { noteListOfTab } from '@/stores/email/tab-lists';
import { useAuthStore } from '@/stores/auth-store';
import { useProTabStore, type ProEmailTabData } from '@/stores/pro-tab-store';
import { useSettingsStore } from '@/stores/settings-store';

// A message's tab: a reply docks under the message, and "next" goes on in the list it came from.

const viewer = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));
vi.mock('@/components/email/email-viewer', () => ({ EmailViewer: (props: Record<string, unknown>) => { viewer.props = props; return null; } }));
const composer = vi.hoisted(() => ({ props: null as Record<string, unknown> | null, closed: vi.fn() }));
vi.mock('@/components/email/email-composer', () => ({
  EmailComposer: (props: { requestCloseRef: { current: unknown }; onClose: () => void }) => {
    composer.props = props as never;
    React.useEffect(() => {
      // The composer's own close: it keeps the text as a draft, then says it is gone.
      props.requestCloseRef.current = (after?: () => void) => { composer.closed(); props.onClose(); after?.(); };
      return () => { props.requestCloseRef.current = null; };
    });
    return <div data-testid="composer" />;
  },
}));

const { ProEmailTabBody } = await import('../pro-email-tab-body');

const email = (id: string) => ({
  id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: { $seen: true }, subject: `Subject ${id}`, preview: `First words of ${id}`,
  from: [{ email: 'sender@example.com', name: 'Sender' }], to: [{ email: 'a@example.org' }], receivedAt: '2026-01-01T00:00:00Z',
}) as unknown as Email;
const toTab = (row: Email): ProEmailTabData => ({ emailId: row.id, accountId: 'acc', clientAccountId: 'login', mailboxId: 'inbox', title: row.subject ?? '' });
const tab = () => useProTabStore.getState().tabs.find((candidate) => candidate.id === 'tab');

function Tab() {
  const data = useProTabStore((s) => s.tabs.find((candidate) => candidate.id === 'tab')?.emailData);
  return data ? <ProEmailTabBody tabId="tab" data={data} /> : null;
}

async function open(id = 'm1') {
  render(<ProTabFocusContext.Provider value={true}><Tab /></ProTabFocusContext.Provider>);
  await waitFor(() => expect((viewer.props?.email as Email | null)?.id).toBe(id));
}
const press = async (action: string) => act(async () => { (viewer.props![action] as () => void)(); });

beforeEach(() => {
  viewer.props = composer.props = null;
  composer.closed.mockClear();
  useEmailStore.setState(useEmailStore.getInitialState(), true);
  const client = {
    getEmail: async (id: string) => email(id), getAccountId: () => 'acc', getUsername: () => 'a@example.org',
    getMailboxes: async () => [], getThread: async () => null,
  };
  useAuthStore.setState({ isAuthenticated: true, client: client as never, activeAccountId: 'login', getClientForAccount: () => client as never });
  useSettingsStore.setState({ replyUnderMessage: true, disableThreading: true });
  useEmailStore.setState({ selectedMailbox: 'inbox', emails: [email('m1'), email('m2')], listRows: null });
  useProTabStore.setState({
    tabs: [
      { id: 'home-mail', kind: 'mail', labelKey: 'mail', closeable: false, paneId: 'main' },
      { id: 'tab', kind: 'email', labelKey: '', closeable: true, paneId: 'main', title: 'Subject m1', emailData: toTab(email('m1')) },
    ],
    activeTabId: 'tab', activeSplitTabId: null, focusedPaneId: 'main',
  });
  noteListOfTab('tab', useEmailStore, false, toTab);
});

describe('a message in a tab', () => {
  it('docks its reply under it, and a second one gets a tab', async () => {
    await open();
    await press('onReply');
    expect(screen.getByTestId('composer')).toBeTruthy();
    expect(composer.props).toMatchObject({ docked: true, mode: 'reply', sourceEmailId: 'm1' });
    expect(tab()?.title).toBe('Subject m1');
    await press('onForward');
    expect(useProTabStore.getState().tabs.map((t) => t.kind)).toEqual(['mail', 'email', 'compose']);
  });

  it('gives a reply a tab with "Replies under the message" off', async () => {
    useSettingsStore.setState({ replyUnderMessage: false });
    await open();
    await press('onReply');
    expect(tab()?.composeData).toBeUndefined();
    expect(useProTabStore.getState().tabs.at(-1)?.kind).toBe('compose');
  });

  it('stays when the reply is sent or closed, and closes after it was kept', async () => {
    await open();
    await press('onReply');
    act(() => (composer.props!.onClose as () => void)());
    expect(screen.queryByTestId('composer')).toBeNull();
    expect(tab()).toBeTruthy();

    await press('onReply');
    act(() => useProTabStore.getState().requestCloseTab('tab'));
    expect(composer.closed).toHaveBeenCalledTimes(1);
    expect(tab()).toBeUndefined();
  });

  it('goes to the next message of its list, after keeping the reply', async () => {
    await open();
    expect(viewer.props!.onNavigatePrev).toBeUndefined();
    await press('onReply');
    await press('onNavigateNext');
    expect(composer.closed).toHaveBeenCalledTimes(1);
    await waitFor(() => expect((viewer.props?.email as Email | null)?.id).toBe('m2'));
    expect(tab()?.emailData?.emailId).toBe('m2');
    expect(viewer.props!.onNavigateNext).toBeUndefined();
    expect(screen.queryByTestId('composer')).toBeNull();
  });

  it('moves a docked reply to a tab of its own with its text', async () => {
    await open();
    await press('onReply');
    const { handOver } = (composer.props!.openInTab as () => { handOver: (state: unknown) => Promise<boolean> })();
    await act(async () => { await handOver({ mode: 'reply', subject: 'Re: Subject m1', body: 'half a sentence' }); });
    expect(useProTabStore.getState().tabs.at(-1)).toMatchObject({ kind: 'compose', title: 'Re: Subject m1', composeData: { sourceEmailId: 'm1', initialData: { body: 'half a sentence' } } });
  });

  // #2514: Reply all keeps the user's group, except in the group's own mailbox.
  it.each([
    ["the user's own mailbox", 'acc', ['sender@example.com', 'team@example.org']],
    ["the group's mailbox", 'team', ['sender@example.com']],
  ])('asks a plugin with the right recipients for a reply to all in %s', async (_name, accountId, expected) => {
    const toGroup = { ...email('m1'), to: [{ email: 'team@example.org' }] };
    const client = Object.assign(useAuthStore.getState().client!, {
      getEmail: async () => toGroup, getAccountInfo: (id: string) => (id === 'team' ? { name: 'team@example.org', isPersonal: false } : null),
    });
    useConfirmedGroups.getState().groups.set(client, new Set(['team']));
    useIdentityStore.setState({ identities: [{ id: 'me', email: 'a@example.org' }, { id: 'team', email: 'team@example.org' }] as never });
    useEmailStore.setState({ mailboxes: [{ id: 'team:inbox', name: 'Inbox', role: 'inbox', isShared: true, accountId: 'team', accountName: 'team@example.org' }] as never });
    useProTabStore.getState().tabs.forEach((each) => { if (each.emailData) each.emailData.accountId = accountId; });
    const asked = vi.fn((_options: { to: string[]; cc: string[] }) => undefined);
    emailHooks.onBeforeCompose.register('test', asked as never);
    try {
      await open();
      await press('onReplyAll');
      const { to, cc } = asked.mock.calls[0][0];
      expect([...to, ...cc].map((address) => /[^\s<>]+@[^\s<>]+/.exec(address)?.[0])).toEqual(expected);
    } finally {
      clearAllHooks();
      resetConfirmedGroups();
      useIdentityStore.setState({ identities: [] });
    }
  });
});
