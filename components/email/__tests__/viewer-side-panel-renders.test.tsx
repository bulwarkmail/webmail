import { render, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { clearAllHooks } from '@/lib/plugin-hooks';

// Without a plugin side panel (or on a phone) the reader leaves the panel's
// component out, instead of drawing it on every commit to render nothing.

vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
}));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
const panelRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock('../plugin-detail-panel', async (importActual) => {
  const actual = await importActual<typeof import('../plugin-detail-panel')>();
  return {
    ...actual,
    PluginDetailPanel: (props: Parameters<typeof actual.PluginDetailPanel>[0]) => {
      panelRenders.count++;
      return actual.PluginDetailPanel(props);
    },
  };
});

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

const row = (id: string) => ({
  id, blobId: `b-${id}`, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: { $seen: true },
  from: [{ name: 'Alice', email: 'alice@example.com' }], to: [{ name: 'Bob', email: 'bob@example.com' }],
  subject: `Subject ${id}`, receivedAt: '2026-01-01T00:00:00Z', preview: 'Hello', hasAttachment: false, size: 100,
}) as unknown as Email;
const full = (id: string) => ({
  ...row(id),
  textBody: [{ partId: '1', type: 'text/html' }], htmlBody: [{ partId: '1', type: 'text/html' }], attachments: [],
  bodyValues: { '1': { value: `<p>Body of ${id}</p>` } },
}) as unknown as Email;

beforeEach(() => {
  clearAllHooks();
  panelRenders.count = 0;
});

describe('the reader without a plugin side panel', () => {
  it('does not draw the panel while messages open', async () => {
    const pane = (email: Email | null, isLoading: boolean) => (
      <EmailViewer email={email} isLoading={isLoading} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />
    );
    const { rerender, container } = render(pane(null, false));
    rerender(pane(row('a'), true));
    rerender(pane(full('a'), false));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    rerender(pane(row('b'), true));
    rerender(pane(full('b'), false));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    expect(container.textContent).toContain('Subject b');
    expect(container.querySelector('[data-reader-side-panel]')).toBeNull();
    expect(panelRenders.count).toBe(0);
  });
});
