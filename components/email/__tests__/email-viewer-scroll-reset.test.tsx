import React from 'react';
import { act, fireEvent, render } from '@testing-library/react';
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
  vi.restoreAllMocks();
});

describe('reader scroll reset across replaced scroll panes', () => {
  it('resets scroll to the top on the next message even after the scroll pane element is replaced', () => {
    const first = makeEmail('e1');
    const second = makeEmail('e2');
    const { container, rerender } = render(
      <EmailViewer email={first} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />,
    );

    const initialPane = container.querySelector<HTMLElement>('[data-reader-scroll]')!;
    expect(initialPane).not.toBeNull();
    initialPane.scrollTop = 180;
    fireEvent.scroll(initialPane);

    // Replace the scroll pane element in place (as switching to/from source or conversation view does).
    const replacement = document.createElement('div');
    replacement.setAttribute('data-reader-scroll', '');
    initialPane.replaceWith(replacement);

    replacement.scrollTop = 240;
    fireEvent.scroll(replacement);

    act(() => {
      rerender(<EmailViewer email={second} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />);
    });

    expect(replacement.scrollTop).toBe(0);
  });
});
