import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A plugin page's count (api.ui.setPages / setPageBadge) shows on its
// navigation entry like the Mail entry's, under the unread-count style, and
// is said with the page's title.

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, params?: Record<string, unknown>) =>
    key === 'name_count' && params ? `${params.name}, ${params.count}` : key,
  useLocale: () => 'en',
}));
vi.mock('../account-switcher', () => ({ AccountSwitcher: () => null }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/keyboard-shortcuts-modal', () => ({ KeyboardShortcutsModal: () => null }));
vi.mock('@/components/search/search-box', () => ({ SearchBox: () => null }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }) }));
vi.mock('@/hooks/use-stalwart-admin', () => ({ useStalwartAdmin: () => false }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/files',
  Link: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => <a href={href} {...rest}>{children}</a>,
}));

const { NavigationRail } = await import('../navigation-rail');
const pages = await import('@/lib/plugin-sandbox/pages');
const { useUpdateStore } = await import('@/stores/update-store');
const { useSettingsStore } = await import('@/stores/settings-store');

beforeEach(() => {
  useUpdateStore.setState({ startPolling: vi.fn() } as never);
  useSettingsStore.setState({ unreadCountStyle: 'count' });
  act(() => pages.setPluginPages('crm', 'CRM', [
    { id: 'calls', title: 'Calls', icon: 'phone' },
    { id: 'contacts', title: 'Contacts', badge: 120 },
  ]));
});
afterEach(() => pages.resetPages());

const link = (id: string) => document.querySelector(`[data-plugin-page-link="crm/${id}"]`)!;

describe.each([
  ['collapsed rail', { orientation: 'vertical', collapsed: true }],
  ['expanded rail', { orientation: 'vertical', collapsed: false }],
  ['bottom bar', { orientation: 'horizontal', collapsed: false }],
] as const)('%s', (_name, props) => {
  it('shows the count the page was declared with, 99+ beyond 99', () => {
    render(<NavigationRail {...props} />);
    expect(link('contacts').querySelector('[data-testid="rail-page-count"]')?.textContent).toBe('99+');
    expect(screen.getByRole('link', { name: 'Contacts, 120' })).toBe(link('contacts'));
    expect(link('calls').querySelector('[data-testid="rail-page-count"]')).toBeNull();
  });

  it('follows setPageBadge and drops the mark at null or 0', () => {
    render(<NavigationRail {...props} />);
    act(() => pages.setPluginPageBadge('crm', 'calls', 2));
    expect(link('calls').querySelector('[data-testid="rail-page-count"]')?.textContent).toBe('2');
    expect(screen.getByRole('link', { name: 'Calls, 2' })).toBe(link('calls'));

    act(() => pages.setPluginPageBadge('crm', 'calls', null));
    expect(link('calls').querySelector('[data-testid="rail-page-count"]')).toBeNull();
    expect(link('calls').getAttribute('aria-label') ?? '').not.toContain('2');
    act(() => pages.setPluginPageBadge('crm', 'contacts', 0));
    expect(link('contacts').querySelector('[data-testid="rail-page-count"]')).toBeNull();
  });

  it('shows a dot under the dot style and keeps the count in the name', () => {
    useSettingsStore.setState({ unreadCountStyle: 'dot' });
    render(<NavigationRail {...props} />);
    expect(link('contacts').querySelector('[data-testid="rail-page-dot"]')).not.toBeNull();
    expect(link('contacts').querySelector('[data-testid="rail-page-count"]')).toBeNull();
    expect(screen.getByRole('link', { name: 'Contacts, 120' })).toBe(link('contacts'));
  });

  it('shows and says nothing when counts are hidden', () => {
    useSettingsStore.setState({ unreadCountStyle: 'hidden' });
    render(<NavigationRail {...props} />);
    expect(link('contacts').querySelector('[data-testid="rail-page-dot"], [data-testid="rail-page-count"]')).toBeNull();
    expect(link('contacts').getAttribute('aria-label') ?? '').not.toContain('120');
  });
});
