import { render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import type { Email } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';

// A Pro email tab opened without an account of its own (from search or a
// notification) read its message through the store's open, which made it
// the Mail tab's open message too.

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
vi.mock('@/hooks/use-confirm-dialog', () => ({ useConfirmDialog: () => ({ dialogProps: {}, confirm: async () => true }) }));
vi.mock('@/components/ui/confirm-dialog', () => ({ ConfirmDialog: () => null }));

import { ProEmailView } from '../pro-email-tab-body';

const message = (id: string, subject: string) => ({
  id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: { $seen: true },
  from: [{ email: 'sam@example.org' }], to: [{ email: 'me@example.org' }], subject, receivedAt: '2026-12-01T10:00:00Z',
  bodyValues: { '1': { value: 'Hi' } }, textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [], attachments: [],
}) as unknown as Email;

afterEach(() => {
  useEmailStore.setState({ selectedEmail: null, emails: [] } as never);
  useAuthStore.setState({ client: null } as never);
});

describe('a Pro email tab without an account of its own', () => {
  it('leaves the message open in the Mail tab as it is', async () => {
    const client = {
      getEmail: vi.fn(async (id: string) => message(id, 'In the tab')),
      getUsername: () => 'me@example.org',
      getAccountId: () => 'a',
    };
    useAuthStore.setState({ client: client as never, activeAccountId: 'login-a' } as never);
    const open = message('mail-open', 'Open in Mail');
    useEmailStore.setState({ selectedEmail: open, emails: [open] } as never);

    render(<ProEmailView emailId="tab-msg" onClose={() => {}} />);
    await waitFor(() => expect((viewerProps.current?.email as { id?: string } | undefined)?.id).toBe('tab-msg'));
    expect(useEmailStore.getState().selectedEmail?.id).toBe('mail-open');
  });
});
