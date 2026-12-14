import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { UnifiedAccountClient } from '@/lib/unified-mailbox';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => 'en',
  useFormatter: () => ({
    dateTime: (d: Date, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en', options).format(d),
  }),
}));

// The accounts the unified mailbox merges, as the settings leave them.
const unifiedAccounts = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock('@/stores/email/account-clients', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores/email/account-clients')>();
  return { ...actual, buildUnifiedAccountClients: vi.fn(async () => unifiedAccounts.list) };
});

import { ContactActivity } from '../contact-activity';
import { useAuthStore } from '@/stores/auth-store';
import type { ContactCard } from '@/lib/jmap/types';

const contact: ContactCard = {
  id: '1',
  addressBookIds: {},
  name: { full: 'Bob Shared' },
  emails: { e0: { address: 'bob@example.com' } },
};

const sharedMail = {
  id: 's1',
  subject: 'Hello from the shared mailbox',
  from: [{ name: 'Bob', email: 'bob@example.com' }],
  receivedAt: '2026-11-30T10:00:00Z',
  mailboxIds: { inbox: true },
};

describe('contact recent emails and the unified mailbox accounts', () => {
  let search: ReturnType<typeof vi.fn>;
  let client: Record<string, unknown>;

  beforeEach(() => {
    search = vi.fn(async (_filter: unknown, accountId?: string) => ({
      emails: accountId === 'owner' ? [sharedMail] : [],
    }));
    client = makeClientDouble({
      getAccountId: () => 'me',
      advancedSearchEmails: search,
      queryAllCalendarEvents: vi.fn(async () => []),
    });
    useAuthStore.setState({ client: client as never });
  });

  afterEach(() => {
    useAuthStore.setState({ client: null });
    unifiedAccounts.list = [];
  });

  const own = (): UnifiedAccountClient => ({
    accountId: 'login-1', accountLabel: 'me@example.com', client: client as never, mailboxes: [],
    clientAccountId: 'login-1', jmapAccountId: 'me', isShared: false,
  });
  const shared = (): UnifiedAccountClient => ({
    accountId: 'owner', accountLabel: 'team@example.com', client: client as never, mailboxes: [],
    clientAccountId: 'login-1', jmapAccountId: 'owner', isShared: true,
  });

  it('lists mail from a shared mailbox kept in the unified mailbox, labelled with its account', async () => {
    unifiedAccounts.list = [own(), shared()];
    render(<ContactActivity contact={contact} />);
    expect(await screen.findByText('Hello from the shared mailbox')).toBeInTheDocument();
    expect(screen.getByTestId('contact-email-account')).toHaveTextContent('team@example.com');
    expect(search.mock.calls.map((call) => call[1])).toContain('owner');
  });

  it('leaves out a shared mailbox the unified mailbox leaves out', async () => {
    unifiedAccounts.list = [own()];
    render(<ContactActivity contact={contact} />);
    expect(await screen.findByText('no_emails')).toBeInTheDocument();
    expect(search.mock.calls.map((call) => call[1])).not.toContain('owner');
  });
});
