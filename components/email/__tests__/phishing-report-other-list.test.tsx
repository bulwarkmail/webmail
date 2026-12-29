import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { usePhishingReportStore } from '@/stores/phishing-report-store';
import { requestPhishingReport } from '@/hooks/use-phishing-report';
import { reportEmailsAsPhishing } from '@/lib/phishing-report-flow';
import { PhishingReportHost } from '../phishing-report-host';

// "Report phishing?" is about a message of the list it was asked in.
vi.mock('@/lib/phishing-report-flow', () => ({
  phishingSetupForEmail: () => ({ address: 'soc@example.org', format: 'forward' }),
  reportEmailsAsPhishing: vi.fn(async () => ({ addresses: [], reported: [], failed: [], notMoved: [], moved: [] })),
}));
const message = { id: 'm1', blobId: 'b1', threadId: 't1', subject: 'Parcel', keywords: {}, mailboxIds: { a: true }, from: [{ email: 'x@example.org' }] } as unknown as Email;
const ask = () => act(() => requestPhishingReport([message], 'inbox'));
const dialog = () => screen.queryByTestId('phishing-report-dialog');
const yes = () => screen.getByTestId('phishing-report-confirm');

beforeEach(() => {
  vi.mocked(reportEmailsAsPhishing).mockClear();
  useAuthStore.setState({ activeAccountId: 'login-a' });
  useEmailStore.setState({ selectedMailbox: 'a', viewingAccountId: null, mailboxes: [] });
});
afterEach(() => {
  cleanup();
  usePhishingReportStore.setState({ pending: null, busy: false, opener: null });
  useAuthStore.setState({ activeAccountId: null });
});

describe('"Report phishing?"', () => {
  it('sends on a yes, also when mail arrived', async () => {
    render(<PhishingReportHost />);
    ask();
    act(() => useEmailStore.setState({ emails: [message] }));
    await act(async () => { fireEvent.click(yes()); });
    expect(reportEmailsAsPhishing).toHaveBeenCalledWith([message]);
  });

  it.each([
    ['folder', () => useEmailStore.getState().selectMailbox('team:a')],
    ['browsed login', () => useEmailStore.setState({ viewingAccountId: 'login-b' })],
    ['login', () => useAuthStore.setState({ activeAccountId: 'login-b' })],
  ])('goes with another %s, and a yes in the same moment sends nothing', async (_what, change) => {
    render(<PhishingReportHost />);
    ask();
    await act(async () => {
      const button = yes();
      change();
      fireEvent.click(button);
    });
    expect(dialog()).toBeNull();
    expect(reportEmailsAsPhishing).not.toHaveBeenCalled();
  });

  it('is gone when the folder changed before it was drawn', () => {
    ask();
    act(() => useEmailStore.getState().selectMailbox('team:a'));
    render(<PhishingReportHost />);
    expect(dialog()).toBeNull();
  });
});
