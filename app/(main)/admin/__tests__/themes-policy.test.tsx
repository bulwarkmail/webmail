import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => {
  const { createTranslator } = await import('use-intl/core');
  const messages = (await import('@/locales/en/common.json')).default;
  return {
    useTranslations: (namespace?: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }),
    useLocale: () => 'en',
    useFormatter: () => ({ dateTime: (d: Date | string) => String(d), relativeTime: (d: Date | string) => String(d), number: (n: number) => String(n) }),
  };
});

// Users have no way to upload a theme (nothing calls the theme store's
// installTheme), so the admin switch that allowed it did nothing.

vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(async (url: string) => {
    const data = url.startsWith('/api/admin/policy') ? { features: { userThemesEnabled: false }, themePolicy: {} } : [];
    return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
  }),
  withBasePath: (p: string) => p,
}));
vi.mock('next/link', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../_pages/use-extension-icons', () => ({ useExtensionIcons: () => () => null }));

import { ThemesPage } from '../_pages/themes';

describe('admin themes policy', () => {
  it('has no switch for user theme uploads, which users cannot do', async () => {
    render(<ThemesPage />);
    expect(await screen.findByText('Allow users to select and apply themes')).toBeInTheDocument();
    expect(screen.queryByText('Users may upload themes')).toBeNull();
  });

  // UI pass 2026-12-10: "No themes installed" in a big box sat above the
  // built-in themes users can pick, with a third marketplace button.
  it('says in one line that none came from the marketplace, without claiming there are no themes', async () => {
    render(<ThemesPage />);
    expect(await screen.findByTestId('themes-none-installed')).toHaveTextContent('built-in themes');
    expect(screen.queryByText('No themes installed')).toBeNull();
    expect(screen.queryByText('Browse the marketplace')).toBeNull();
  });
});
