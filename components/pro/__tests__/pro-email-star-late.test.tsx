import { act, render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import React from 'react';

// A folder tab's reader shows the row picked in its list. A star clicked on
// one message whose confirmation came back after the next row was picked
// starred the next message on screen.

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
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key, useLocale: () => 'en' }));
vi.mock('@/stores/toast-store', () => ({ toast: { error: () => {}, success: () => {} } }));
vi.mock('@/hooks/use-confirm-dialog', () => ({ useConfirmDialog: () => ({ dialogProps: {}, confirm: async () => true }) }));
vi.mock('@/components/ui/confirm-dialog', () => ({ ConfirmDialog: () => null }));

function selectorStore<T extends object>(state: T) {
  const hook = (sel?: (s: T) => unknown) => (typeof sel === 'function' ? sel(state) : state);
  hook.getState = () => state;
  hook.subscribe = () => () => {};
  return hook;
}

const auth = vi.hoisted(() => ({ state: { client: null as unknown, activeAccountId: 'alice', getClientForAccount: () => undefined } }));
vi.mock('@/stores/auth-store', () => ({ useAuthStore: selectorStore(auth.state) }));

const star = vi.hoisted(() => ({ release: () => {} }));
vi.mock('@/stores/email-store', () => ({
  useEmailStore: selectorStore({
    fetchEmailContent: async () => null,
    moveToMailbox: async () => true,
    markAsRead: async () => true,
    toggleStar: () => new Promise<boolean>((resolve) => { star.release = () => resolve(true); }),
    setEmailKeywordsLocal: () => {},
    mailboxes: [{ id: 'inbox', role: 'inbox', name: 'Inbox' }],
    emails: [],
    selectedEmail: null,
    selectedMailbox: 'inbox',
  }),
}));
vi.mock('@/stores/identity-store', () => ({ useIdentityStore: selectorStore({ identities: [] }) }));
vi.mock('@/stores/settings-store', () => ({ useSettingsStore: selectorStore({}) }));
vi.mock('@/stores/pro-tab-store', () => ({ useProTabStore: selectorStore({ openComposeTab: () => {}, closeTab: () => {}, updateTabTitle: () => {} }) }));

import { ProEmailView } from '../pro-email-tab-body';

const message = (id: string) => ({
  id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: { $seen: true },
  from: [{ email: 'sam@example.org' }], to: [{ email: 'me@example.org' }], subject: id,
  bodyValues: { '1': { value: 'Hi' } }, textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [], attachments: [],
});

describe('the star in a folder tab reader', () => {
  it('stays off the next message when the first one\'s star is confirmed after it opened', async () => {
    const client = {
      getEmail: vi.fn(async (id: string) => message(id)),
      getUsername: () => 'me@example.org',
      getAccountId: () => 'a',
    };
    const view = (id: string) => <ProEmailView emailId={id} client={client as never} clientAccountId="alice" onClose={() => {}} />;
    const { rerender } = render(view('m1'));
    await waitFor(() => expect((viewerProps.current?.email as { id?: string } | undefined)?.id).toBe('m1'));

    let starred: Promise<void> = Promise.resolve();
    act(() => { starred = (viewerProps.current!.onToggleStar as () => Promise<void>)(); });
    rerender(view('m2'));
    await waitFor(() => expect((viewerProps.current?.email as { id?: string } | undefined)?.id).toBe('m2'));

    await act(async () => { star.release(); await starred; });
    const shown = viewerProps.current!.email as { id: string; keywords: Record<string, boolean> };
    expect(shown.id).toBe('m2');
    expect(shown.keywords.$flagged).toBeFalsy();
  });

  it('takes the color bits off with the star (#2083)', async () => {
    const client = {
      getEmail: vi.fn(async (id: string) => ({ ...message(id), keywords: { $seen: true, $flagged: true, $mailflagbit2: true } })),
      getUsername: () => 'me@example.org',
      getAccountId: () => 'a',
    };
    render(<ProEmailView emailId="m3" client={client as never} clientAccountId="alice" onClose={() => {}} />);
    await waitFor(() => expect((viewerProps.current?.email as { id?: string } | undefined)?.id).toBe('m3'));

    let unstarred: Promise<void> = Promise.resolve();
    act(() => { unstarred = (viewerProps.current!.onToggleStar as () => Promise<void>)(); });
    await act(async () => { star.release(); await unstarred; });
    expect((viewerProps.current!.email as { keywords: Record<string, boolean> }).keywords).toEqual({ $seen: true });
  });
});
