import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';

vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
}));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', NoopResizeObserver);

const { EmailViewer } = await import('../email-viewer');
const { useSourceRequestStore } = await import('@/hooks/use-message-file-actions');

const mailboxes = [
  { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
] as unknown as Mailbox[];

const makeEmail = (id: string): Email => ({
  id, blobId: `b-${id}`, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: { $seen: true },
  from: [{ name: 'Alice', email: 'alice@example.com' }], to: [], subject: `Subject ${id}`, receivedAt: '2026-01-01T00:00:00Z',
  preview: '', hasAttachment: false, size: 1, textBody: [{ partId: 'p1', type: 'text/plain' }], htmlBody: [], attachments: [],
  bodyValues: { p1: { value: 'Hello world' } },
}) as unknown as Email;

afterEach(() => {
  useSourceRequestStore.setState({ key: null, unread: null });
  vi.restoreAllMocks();
});

describe('reader scroll reset when switching messages', () => {
  it('resets scroll to the top when scrolled in the same frame before a scroll event fires', () => {
    const first = makeEmail('e1');
    const second = makeEmail('e2');
    const { container, rerender } = render(
      <EmailViewer email={first} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />,
    );

    const pane = container.querySelector<HTMLElement>('[data-reader-scroll]')!;
    expect(pane).not.toBeNull();
    pane.scrollTop = 240;

    act(() => {
      rerender(<EmailViewer email={second} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />);
    });

    expect(pane.scrollTop).toBe(0);
  });

  it('resets scroll to the top after opening View source, scrolling it back to top, and switching messages', async () => {
    const first = makeEmail('e1');
    const second = makeEmail('e2');
    const fakeClient = {
      fetchBlob: async () => new Blob(['From: a@b\n\nHello\n'.repeat(200)]),
      getAccountId: () => 'acc1',
    };
    const blobSource = { client: fakeClient as never, accountId: 'acc1', clientAccountId: 'login' } as never;
    const { container, rerender } = render(
      <EmailViewer email={first} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" blobSource={blobSource} />,
    );

    const pane = container.querySelector<HTMLElement>('[data-reader-scroll]')!;
    pane.scrollTop = 300;
    fireEvent.scroll(pane);

    await act(async () => { useSourceRequestStore.setState({ key: 'e1', unread: null }); });
    const sourcePane = await screen.findByTestId('email-source');
    sourcePane.scrollTop = 100;
    fireEvent.scroll(sourcePane);
    sourcePane.scrollTop = 0;
    fireEvent.scroll(sourcePane);

    act(() => {
      rerender(<EmailViewer email={second} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" blobSource={blobSource} />);
    });

    expect(pane.scrollTop).toBe(0);
  });
});
