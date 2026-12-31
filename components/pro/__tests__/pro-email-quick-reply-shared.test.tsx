import { act, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';

/** A quick reply kept as a draft has the sender the reply would have gone out with (#2525). */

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
vi.mock('@/lib/popout/window-role', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/popout/window-role')>(),
  isPopoutWindow: () => true,
}));
const rescue = vi.hoisted(() => vi.fn((draft: { fromEmail?: string }) => !!draft));
vi.mock('@/lib/popout/channel', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/popout/channel')>(),
  watchMainWindow: () => ({ alive: () => true, rescue, stop: () => {} }),
}));

const { selectorStore } = await vi.hoisted(() => import('./helpers/selector-store'));
vi.mock('@/stores/auth-store', () => ({
  useAuthStore: selectorStore({ client: null, activeAccountId: 'login', getClientForAccount: () => undefined }),
}));
vi.mock('@/stores/email-store', () => ({
  useEmailStore: selectorStore({
    fetchEmailContent: async () => null,
    markAsRead: async () => {},
    setEmailKeywordsLocal: () => {},
    mailboxes: [{ id: 'team:inbox', name: 'Inbox', isShared: true, accountId: 'team', accountName: 'team@example.org' }],
    accountMailboxes: {},
    accountSharedMailboxes: {},
    emails: [],
    selectedEmail: null,
  }),
}));
vi.mock('@/stores/identity-store', () => ({
  useIdentityStore: selectorStore({ identities: [
    { id: 'me', email: 'me@example.org', name: 'Me' }, { id: 'team', email: 'team@example.org', name: 'Team' },
  ] }),
}));

import { ProEmailView } from '../pro-email-view';

const MESSAGE = {
  id: 'm1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true }, subject: 'Hello', receivedAt: '2026-01-01T00:00:00Z',
  from: [{ email: 'bob@example.net' }], to: [{ email: 'me@example.org' }], cc: [{ email: 'team@example.org' }],
  bodyValues: { '1': { value: 'Hi' } }, textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [{ partId: '1', type: 'text/plain' }], attachments: [],
};

describe('the draft of a quick reply in a shared mailbox', () => {
  const createDraft = vi.fn(async (...args: unknown[]) => `draft-${args.length}`);
  beforeEach(async () => {
    viewerProps.current = null;
    createDraft.mockClear();
    const client = { getEmail: async () => MESSAGE, getAccountId: () => 'own', getUsername: () => 'me@example.org', getThread: async () => null, createDraft };
    vi.spyOn(await import('@/lib/login-client'), 'loginClientOf').mockReturnValue(client as never);
    render(<ProEmailView emailId="m1" client={client as never} clientAccountId="login" accountId="team" onClose={() => {}} />);
    await waitFor(() => expect(viewerProps.current?.email).toBeTruthy());
  });

  it('is from the mailbox when it is saved here', async () => {
    await act(async () => { await (viewerProps.current!.onSaveQuickReplyDraft as (body: string) => Promise<string>)('On it.'); });
    expect(createDraft.mock.calls[0][6]).toBe('team@example.org');
  });

  it('is from the mailbox when the main window saves it', () => {
    (viewerProps.current!.onHandOverQuickReply as (body: string) => boolean)('On it.');
    expect(rescue.mock.calls[0][0].fromEmail).toBe('team@example.org');
  });
});
