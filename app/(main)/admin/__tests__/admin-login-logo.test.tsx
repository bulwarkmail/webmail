import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// The admin sign-in page renders in full on the server, which can't know the
// theme: it sends both logos and CSS shows the one for the theme, instead of
// the light logo turning white after the first paint in dark mode.

vi.mock('@/hooks/use-config', () => ({
  useConfig: () => ({
    appName: 'Webmail',
    loginLogoLightUrl: '/branding/light.svg',
    loginLogoDarkUrl: '/branding/dark.svg',
  }),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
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

const { AdminLoginForm } = await import('../login/_login-form');

describe('admin sign-in logo', () => {
  it('sends the light and the dark logo, each for its theme', () => {
    const container = document.createElement('div');
    container.innerHTML = renderToString(<AdminLoginForm passwordLogin sso={false} />);
    const logos = [...container.querySelectorAll('img')].map((img) => [img.getAttribute('src'), img.className]);
    expect(logos).toEqual([
      ['/branding/light.svg', expect.stringContaining('dark:hidden')],
      ['/branding/dark.svg', expect.stringContaining('hidden dark:block')],
    ]);
  });
});
