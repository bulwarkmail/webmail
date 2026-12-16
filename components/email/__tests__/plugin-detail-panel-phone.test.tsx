import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The reader's plugin panel (email-detail-sidebar) on a phone: no panel
// beside the message, an entry per plugin in the More panel instead, which
// opens that plugin's panel over the whole screen; the plugin's own
// api.ui.openPanel does the same. It used to answer null there.

vi.mock('next-intl', () => ({ useTranslations: () => (key: string, values?: Record<string, string>) => (values?.name ? `${key}:${values.name}` : key) }));
vi.mock('@/components/plugins/plugin-iframe-slot', async () => ({
  PluginIframeSlot: (await import('@/components/plugins/__tests__/fake-plugin-offer')).FakeIframeSlot,
}));

import { PluginDetailPanel, ReaderPanelPhoneEntries, useReaderPanelPhoneProps, usePluginDetailPanel } from '../plugin-detail-panel';
import { clearOffers, offerSlots, slotProps } from '@/components/plugins/__tests__/fake-plugin-offer';
import { requestPanel, resetPanelRequests } from '@/lib/plugin-sandbox/panel-requests';
import { useUIStore } from '@/stores/ui-store';

/** The entries as the phone's More panel mounts them: only while a message with plugin panels is open. */
function MoreEntries({ onRan }: { onRan: () => void }) {
  const props = useReaderPanelPhoneProps();
  return props ? <ReaderPanelPhoneEntries props={props} onRan={onRan} /> : null;
}

const EXTRA = { email: { id: 'm1', subject: 'Order shipped' }, selection: null, listSelection: null, focusRequest: 0 };

function Reader({ isMobile }: { isMobile: boolean }) {
  const panel = usePluginDetailPanel({ isMobile, mvViewer: false, viewerRootEl: null });
  const extraProps = React.useMemo(() => ({ ...EXTRA, focusRequest: panel.focusRequest }), [panel.focusRequest]);
  return (
    <>
      <div data-testid="toolbar">{panel.toggle}</div>
      {panel.hasPanel && <PluginDetailPanel panel={panel} extraProps={extraProps} label="plugin_panel" />}
    </>
  );
}

beforeEach(() => {
  localStorage.clear();
  useUIStore.setState({ isMobile: true, isCompact: false });
});
afterEach(() => {
  cleanup();
  clearOffers();
  resetPanelRequests();
  useUIStore.setState({ isMobile: false, isCompact: false });
});

describe('the reader\'s plugin panel on a phone', () => {
  it('has an entry per plugin in the More panel that opens its panel over the screen', async () => {
    offerSlots('quick-notes', ['email-detail-sidebar']);
    offerSlots('ai', ['email-detail-sidebar'], { fill: ['email-detail-sidebar'] });
    render(<><Reader isMobile /><div role="menu"><MoreEntries onRan={() => {}} /></div></>);
    expect(screen.getByTestId('toolbar').childElementCount).toBe(0);
    expect(document.querySelector('[data-plugin-detail-panel]')).toBeNull();

    fireEvent.click(await screen.findByTestId('plugin-panel-entry-email-detail-sidebar-ai'));
    const view = screen.getByRole('dialog', { name: 'ai' });
    expect(view).toHaveAttribute('data-plugin-phone-view-slot', 'email-detail-sidebar');
    // Only that plugin's frame, filling the view, with the message.
    const frames = screen.getAllByTestId('slot-email-detail-sidebar');
    expect(frames).toHaveLength(1);
    expect(frames[0]).toHaveAttribute('data-plugin', 'ai');
    expect(frames[0].dataset.fill).toBe('true');
    expect(slotProps(frames[0])).toMatchObject({ email: { id: 'm1' }, focusRequest: 1 });
  });

  it('opens and closes on the plugin\'s request', () => {
    offerSlots('quick-notes', ['email-detail-sidebar']);
    render(<Reader isMobile />);
    let open: boolean | null = null;
    act(() => { open = requestPanel('quick-notes', 'email-detail-sidebar', 'open', undefined); });
    expect(open).toBe(true);
    expect(screen.getByRole('dialog', { name: 'quick-notes' })).toBeInTheDocument();
    act(() => { open = requestPanel('quick-notes', 'email-detail-sidebar', 'toggle', undefined); });
    expect(open).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('has no entries without an open message, nor above a phone', () => {
    offerSlots('quick-notes', ['email-detail-sidebar']);
    const { unmount } = render(<MoreEntries onRan={() => {}} />);
    expect(screen.queryByRole('menuitem')).toBeNull();
    unmount();
    useUIStore.setState({ isMobile: false });
    render(<><Reader isMobile={false} /><MoreEntries onRan={() => {}} /></>);
    expect(screen.queryByTestId('plugin-panel-entry-email-detail-sidebar-quick-notes')).toBeNull();
    expect(screen.getByTestId('toolbar').childElementCount).toBe(1);
  });
});
