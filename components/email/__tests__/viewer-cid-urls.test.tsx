// The reader kept the open message's inline-image URLs until the next
// message's own had been fetched: in between, the next message's body was
// built with the previous one's blob: URLs wherever their Content-IDs
// matched. The conversation view already hid the previous set.
import { act, render, waitFor } from '@testing-library/react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
  useIsDesktop: () => true,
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
const { useAuthStore } = await import('@/stores/auth-store');

// The first message's part arrives at once, the second's never does.
const client = new Proxy({
  getAccountId: () => 'me',
  fetchBlob: (blobId: string) => (blobId === 'first' ? Promise.resolve(new Blob(['png'], { type: 'image/png' })) : new Promise(() => {})),
} as Record<string, unknown>, {
  get: (target, prop) => (prop in target ? target[prop as string] : prop === 'then' ? undefined : vi.fn().mockResolvedValue(null)),
}) as unknown as IJMAPClient;

const mailboxes = [{ id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } }] as unknown as Mailbox[];

const message = (id: string, blobId: string) => ({
  id, blobId: `b-${id}`, threadId: id, mailboxIds: { inbox: true }, keywords: { $seen: true },
  from: [{ name: 'Sender', email: 'sender@t.example' }], to: [{ email: 'me@example.org' }],
  subject: id, receivedAt: '2026-01-01T00:00:00Z', preview: id, hasAttachment: false, size: 100,
  textBody: [], htmlBody: [{ partId: '1', type: 'text/html' }],
  attachments: [{ partId: '2', blobId, cid: '<logo@x>', type: 'image/png', name: 'logo.png', disposition: 'inline', size: 3 }],
  bodyValues: { '1': { value: `<p>${id}</p><img src="cid:logo@x">` } },
}) as unknown as Email;

beforeAll(() => {
  let n = 0;
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:test/${++n}`, revokeObjectURL: () => {} }));
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => useAuthStore.setState({ client } as never));

describe('reader inline images', () => {
  it('never builds the next message with the previous one\'s blob: URLs', async () => {
    const srcdoc = () => document.querySelector('iframe')?.getAttribute('srcdoc') ?? '';
    const view = render(<EmailViewer email={message('first', 'first')} isLoading={false} mailboxes={mailboxes} selectedMailbox="inbox" />);
    await waitFor(() => expect(srcdoc()).toMatch(/src="blob:test\/\d+"/));
    const firstUrl = /src="(blob:test\/\d+)"/.exec(srcdoc())![1];

    view.rerender(<EmailViewer email={message('second', 'second')} isLoading={false} mailboxes={mailboxes} selectedMailbox="inbox" />);
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(srcdoc()).toContain('<p>second</p>');
    expect(srcdoc()).not.toContain(firstUrl);
  }, 30_000);
});
