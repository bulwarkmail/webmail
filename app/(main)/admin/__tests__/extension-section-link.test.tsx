import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A link to one section of a plugin's admin page (/admin/plugins/<id>#settings,
// as a plugin's api.admin.openConfigPage opens it) shows that section: the
// browser looks for the anchor when the page loads, before the plugin has.

const routes: Record<string, unknown> = {};
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async (url: string) => (
    new Response(JSON.stringify(routes[url.split('?')[0]] ?? {}), { status: 200, headers: { 'content-type': 'application/json' } })
  )),
  withBasePath: (p: string) => p,
}));
vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../_pages/use-extension-icons', () => ({ useExtensionIcons: () => () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.mock('@/components/plugins/plugin-iframe-slot', () => ({ PluginIframeSlot: () => null }));

import { ExtensionDetailPage } from '../_pages/extension-detail';

const scrolled: Array<string | null> = [];
const original = Element.prototype.scrollIntoView;

beforeEach(() => {
  scrolled.length = 0;
  Element.prototype.scrollIntoView = function scrollIntoView(this: Element) { scrolled.push(this.getAttribute('data-settings-section')); };
  routes['/api/admin/plugins'] = [{
    id: 'ai-assistant', name: 'AI Assistant', version: '2.3.0', enabled: true, author: 'x', description: '', permissions: ['admin:config'],
    configSchema: { anthropicKey: { type: 'secret', label: 'Anthropic API key' } },
  }];
  routes['/api/admin/plugins/ai-assistant/config'] = {};
});
afterEach(() => {
  Element.prototype.scrollIntoView = original;
  window.history.replaceState(null, '', '/');
});

describe("a link to a section of a plugin's admin page", () => {
  it('shows the section once the plugin has loaded', async () => {
    window.history.replaceState(null, '', '/admin/plugins/ai-assistant#settings');
    render(<ExtensionDetailPage kind="plugin" id="ai-assistant" />);
    await screen.findByText('Anthropic API key');
    await waitFor(() => expect(scrolled).toEqual(['settings']));
  });

  it('stays at the top without one, and for a name that is no section', async () => {
    render(<ExtensionDetailPage kind="plugin" id="ai-assistant" />);
    await screen.findByText('Anthropic API key');
    expect(scrolled).toEqual([]);
    window.history.replaceState(null, '', '/admin/plugins/ai-assistant#"],[data-x="');
    render(<ExtensionDetailPage kind="plugin" id="ai-assistant" />);
    await waitFor(() => expect(screen.getAllByText('Anthropic API key')).toHaveLength(2));
    expect(scrolled).toEqual([]);
  });
});
