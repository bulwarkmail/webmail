import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Email } from '@/lib/jmap/types';

// With contacts turned off by the admin, the sender's picture and names in the
// reader don't open a contact card with "Add to contacts", which would file
// the address in a contact list the user can't see anywhere else.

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
const { usePolicyStore } = await import('@/stores/policy-store');

const email = {
  id: 'e1', blobId: 'b1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
  from: [{ name: 'Alice', email: 'alice@example.com' }], to: [{ name: 'Bob', email: 'bob@example.com' }],
  subject: 'Hello', receivedAt: '2026-01-01T00:00:00Z', preview: 'Hello',
  hasAttachment: false, size: 100, textBody: [], htmlBody: [], attachments: [], bodyValues: {},
} as unknown as Email;

function clickSenderPicture() {
  render(<EmailViewer email={email} mailboxes={[]} selectedMailbox="inbox" />);
  const picture = screen.getAllByTitle('alice@example.com').find((el) => el.tagName === 'BUTTON')!;
  act(() => { fireEvent.click(picture); });
}

describe('contact card in the reader', () => {
  beforeEach(() => {
    usePolicyStore.setState({ isFeatureEnabled: () => true } as never);
  });

  it("opens from the sender's picture when contacts are on", () => {
    clickSenderPicture();
    expect(screen.getByText('contact_sidebar.add_to_contacts')).toBeTruthy();
  });

  it("doesn't open when the admin turned contacts off", () => {
    usePolicyStore.setState({ isFeatureEnabled: (feature: string) => feature !== 'contactsEnabled' } as never);
    clickSenderPicture();
    expect(screen.queryByText('contact_sidebar.not_in_contacts')).toBeNull();
    expect(screen.queryByText('contact_sidebar.add_to_contacts')).toBeNull();
  });
});
