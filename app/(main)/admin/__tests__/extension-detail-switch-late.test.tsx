import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

// The extension page stays mounted from one extension to the next. When the
// first one's details came back after the second one's, the page showed the
// first extension under the second one's address.

const plugin = (id: string, name: string) => ({ id, name, version: '1.0.0', enabled: true, author: 'x', description: '', permissions: [] });
const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
const LIST = [plugin('first', 'First Plugin'), plugin('second', 'Second Plugin')];

let calls = 0;
let releaseFirst: () => void = () => {};
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn((url: string) => {
    if (url === '/api/admin/plugins' && calls++ === 0) {
      return new Promise<Response>((resolve) => { releaseFirst = () => resolve(json(LIST)); });
    }
    return Promise.resolve(json(url === '/api/admin/plugins' ? LIST : {}));
  }),
  withBasePath: (p: string) => p,
}));
vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../_pages/use-extension-icons', () => ({ useExtensionIcons: () => () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.mock('@/components/plugins/plugin-iframe-slot', () => ({ PluginIframeSlot: () => null }));

import { ExtensionDetailPage } from '../_pages/extension-detail';

describe('the extension page opened on another extension', () => {
  it('shows the extension opened last when the one before answers later', async () => {
    const { rerender } = render(<ExtensionDetailPage kind="plugin" id="first" />);
    rerender(<ExtensionDetailPage kind="plugin" id="second" />);
    expect((await screen.findAllByText('Second Plugin')).length).toBeGreaterThan(0);
    releaseFirst();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryAllByText('First Plugin')).toHaveLength(0);
    expect(screen.getAllByText('Second Plugin').length).toBeGreaterThan(0);
  });
});
