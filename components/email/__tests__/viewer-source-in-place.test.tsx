import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { actionKeyFor, mailOrigin, markOrigin } from '@/lib/mail-origin';

// "View source" takes the place of the message's body in the reader, and ends with the message.

vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
}));
vi.mock('@/components/tour/tour-provider', () => ({ useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }) }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
const { EmailViewer } = await import('../email-viewer');
const { useSourceRequestStore } = await import('@/hooks/use-message-file-actions');
const { useSettingsStore } = await import('@/stores/settings-store');

const mail = (id: string) => ({
  id, blobId: `blob-${id}`, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: {}, size: 1, preview: 'hi', hasAttachment: false,
  from: [{ name: 'News', email: 'news@shop.example' }], to: [{ email: 'me@example.org' }], subject: `Subject ${id}`, receivedAt: '2026-01-01T00:00:00Z',
  textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [], attachments: [], bodyValues: { 1: { value: `Body ${id}` } },
}) as unknown as Email;
const onMarkAsRead = vi.fn();
const client = { fetchBlob: async (blobId: string) => new Blob([`Source of ${blobId}`]), getAccountId: () => 'acc' };
const reader = (id: string, email = mail(id)) => (
  <EmailViewer email={email} isLoading={false} mailboxes={[]} selectedMailbox="inbox" currentMailboxRole="inbox" onMarkAsRead={onMarkAsRead}
    blobSource={{ client, accountId: 'acc', clientAccountId: 'login' } as never} />
);
const ask = (id: string, unread: string | null = null) => act(async () => { useSourceRequestStore.setState({ key: id, unread }); });
const body = () => document.querySelector('[data-reader-body]')!;

beforeEach(() => { onMarkAsRead.mockClear(); useSettingsStore.setState({ markAsReadDelay: 0 }); useSourceRequestStore.setState({ key: null, unread: null }); });
afterEach(() => { cleanup(); useSettingsStore.setState(useSettingsStore.getInitialState(), true); });

describe('the source of the open message', () => {
  it('shows in the place of its body, below its header, and goes back on asking again', async () => {
    render(reader('m1'));
    await ask('m1');
    expect(await screen.findByTestId('email-source')).toHaveTextContent('Source of blob-m1');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(body()).toHaveClass('hidden');
    expect(screen.getByText('Subject m1')).toBeVisible();
    await ask('m1');
    expect(screen.queryByTestId('email-source')).not.toBeInTheDocument();
    expect(body()).not.toHaveClass('hidden');
  });

  it('ends with the next message', async () => {
    const { rerender } = render(reader('m1'));
    await ask('m1');
    await screen.findByTestId('email-source');
    rerender(reader('m2'));
    expect(screen.queryByTestId('email-source')).not.toBeInTheDocument();
    rerender(reader('m1'));
    expect(screen.queryByTestId('email-source')).not.toBeInTheDocument();
  });

  it('is that of the message asked for, also when the open one has its id', async () => {
    const from = (account: string) => markOrigin(mail('m1'), mailOrigin('https://mail.example', 'own', account));
    const { rerender } = render(reader('m1', from('team')));
    await ask(actionKeyFor(from('own')));
    expect(screen.queryByTestId('email-source')).not.toBeInTheDocument();
    rerender(reader('m1', from('own')));
    await screen.findByTestId('email-source');
    rerender(reader('m1', from('team')));
    expect(screen.queryByTestId('email-source')).not.toBeInTheDocument();
  });

  it('reads nothing of a message opened for it until its body shows', async () => {
    useSourceRequestStore.setState({ key: 'm1', unread: 'm1' });
    render(reader('m1'));
    await screen.findByTestId('email-source');
    expect(onMarkAsRead).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }); });
    expect(onMarkAsRead).toHaveBeenCalledWith('m1', true, { automatic: true });
  });
});
