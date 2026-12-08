import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import type { ReactElement, ReactNode } from 'react';

// The fonts the admin listed for themes (#1277) come from the root layout, so
// every page, the login included, has their @font-face rules from the first
// paint. Same stubs as layout-login-backdrop.test.ts.
vi.mock('@/app/globals.css', () => ({}));
vi.mock('next/font/google', () => ({
  Geist: () => ({ variable: '--font-geist-sans' }),
  Geist_Mono: () => ({ variable: '--font-geist-mono' }),
  Hanken_Grotesk: () => ({ variable: '--font-hanken' }),
}));
vi.mock('@/components/service-worker-registration', () => ({ ServiceWorkerRegistration: () => null }));
vi.mock('@/components/favicon-badge', () => ({ FaviconBadge: () => null }));
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
  getTranslations: async () => (k: string) => k,
}));
vi.mock('next/headers', () => ({ headers: vi.fn() }));
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: vi.fn(async () => {}),
    get: vi.fn(),
    getAllWithSources: vi.fn(() => ({})),
  },
}));

import RootLayout from '@/app/(main)/layout';
import { headers } from 'next/headers';
import { configManager } from '@/lib/admin/config-manager';

const mockGet = configManager.get as unknown as Mock;

function withConfig(values: Record<string, unknown>) {
  mockGet.mockImplementation((key: string, fallback: unknown) =>
    key in values ? values[key] : fallback,
  );
}

type Props = { id?: string; nonce?: string; dangerouslySetInnerHTML?: { __html: string }; children?: ReactNode } & Record<string, unknown>;

function findStyle(node: ReactNode): ReactElement<Props> | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findStyle(child);
      if (found) return found;
    }
    return null;
  }
  const el = node as ReactElement<Props>;
  if (el.type === 'style' && el.props.id === 'theme-fonts') return el;
  return findStyle(el.props?.children);
}

async function render() {
  const html = (await RootLayout({ children: null })) as ReactElement<Props>;
  const style = findStyle(html);
  return {
    css: style ? style.props.dangerouslySetInnerHTML?.__html ?? '' : null,
    nonce: style?.props.nonce,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  (headers as unknown as Mock).mockResolvedValue(new Headers({ host: 'mail.example.com', 'x-nonce': 'abc123' }));
  withConfig({});
});

describe('root layout theme fonts', () => {
  it('adds nothing when the admin listed no fonts', async () => {
    expect((await render()).css).toBeNull();
  });

  it('writes the @font-face rules for the listed fonts, with the page nonce', async () => {
    withConfig({
      themeFonts: [
        { family: 'Source Sans 3', src: '/brand/fonts/ss3.woff2', weight: '200 900' },
        { family: 'Source Sans 3', src: '/brand/fonts/ss3-italic.woff2', weight: '200 900', style: 'italic' },
      ],
    });
    const { css, nonce } = await render();
    expect(css).toContain('@font-face{font-family:"Source Sans 3";src:url("/brand/fonts/ss3.woff2") format("woff2");font-weight:200 900;font-style:normal');
    expect(css).toContain('url("/brand/fonts/ss3-italic.woff2")');
    expect(css).toContain('font-style:italic');
    expect(nonce).toBe('abc123');
  });

  it('leaves out a font from another host, keeping the others', async () => {
    withConfig({
      themeFonts: [
        { family: 'Tracker', src: 'https://tracker.example.net/f.woff2' },
        { family: 'Brand', src: '/fonts/brand.woff2' },
      ],
    });
    const { css } = await render();
    expect(css).not.toContain('tracker.example.net');
    expect(css).toContain('"Brand"');
  });

  it('adds nothing for a value that is not a list', async () => {
    withConfig({ themeFonts: null });
    expect((await render()).css).toBeNull();
  });
});
