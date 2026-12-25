import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import type { ReactElement, ReactNode } from 'react';

// What the root layout writes into every page's <head> and <html>, so the
// page and its skeleton have it on the first paint. The layout drags in CSS,
// fonts and client components that the tests never render.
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

function onHost(host: string, extra: Record<string, string> = {}) {
  (headers as unknown as Mock).mockResolvedValue(new Headers({ host, ...extra }));
}

type Props = { id?: string; name?: string; content?: string; nonce?: string; dangerouslySetInnerHTML?: { __html: string }; children?: ReactNode } & Record<string, unknown>;

/** The first element in the rendered tree that `match` accepts, or null. */
function find(node: ReactNode, match: (el: ReactElement<Props>) => boolean): ReactElement<Props> | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, match);
      if (found) return found;
    }
    return null;
  }
  const el = node as ReactElement<Props>;
  if (match(el)) return el;
  return find(el.props?.children, match);
}

/** The <html> element's props and the <style id={id}> in it. */
async function render(id: string) {
  const html = (await RootLayout({ children: null })) as ReactElement<Props>;
  const style = find(html, (el) => el.type === 'style' && el.props.id === id);
  return {
    html: html.props,
    css: style ? style.props.dangerouslySetInnerHTML?.__html ?? '' : null,
    nonce: style?.props.nonce,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  onHost('mail.example.com');
  withConfig({});
});

describe('root layout brand palette', () => {
  const paletteCss = async () => (await render('brand-palette')).css;

  const branding = [
    { host: 'one.example.com', palette: { light: { primary: '#0b3d91' }, dark: { primary: '#7cc4ff' } } },
    { host: 'two.example.com', palette: { light: { primary: '#7c2d12', accent: 'url(x)' } } },
    { host: 'plain.example.com', loginCompanyName: 'Plain' },
  ];

  it("renders the requesting host's palette in <head>", async () => {
    withConfig({ domainBranding: branding });
    onHost('one.example.com');
    expect(await paletteCss()).toBe(':root{--brand-primary:#0b3d91;--brand-dark-primary:#7cc4ff}');
    onHost('two.example.com');
    expect(await paletteCss()).toBe(':root{--brand-primary:#7c2d12}');
  });

  it('reads the host from X-Forwarded-Host like the rest of the branding', async () => {
    withConfig({ domainBranding: JSON.stringify(branding) });
    onHost('internal:3000', { 'x-forwarded-host': 'two.example.com' });
    expect(await paletteCss()).toBe(':root{--brand-primary:#7c2d12}');
  });

  it("carries the request's CSP nonce", async () => {
    withConfig({ domainBranding: branding });
    onHost('one.example.com', { 'x-nonce': 'abc123' });
    expect((await render('brand-palette')).nonce).toBe('abc123');
  });

  it('renders no style element for a host without a palette', async () => {
    withConfig({ domainBranding: branding });
    onHost('plain.example.com');
    expect(await paletteCss()).toBeNull();
    onHost('other.example.com');
    expect(await paletteCss()).toBeNull();
  });

  it('renders no style element without DOMAIN_BRANDING', async () => {
    expect(await paletteCss()).toBeNull();
  });

  it('renders no style element when every value was invalid', async () => {
    withConfig({
      domainBranding: [{ host: 'mail.example.com', palette: { light: { primary: '#fff;}</style><script>' } } }],
    });
    expect(await paletteCss()).toBeNull();
  });
});

describe('root layout login backdrop', () => {
  const backdrop = () => render('login-backdrop');

  it('adds nothing when the admin set nothing', async () => {
    const { html, css } = await backdrop();
    expect(css).toBeNull();
    expect(html['data-login-layout']).toBeUndefined();
    expect(html['data-login-bg']).toBeUndefined();
  });

  it('writes the default picture, dim and blur, and marks the split layout', async () => {
    withConfig({
      loginLayout: 'split',
      loginBackgroundLightUrl: '/api/admin/branding/loginBackgroundLightUrl.jpg?v=3',
      loginBackgroundDim: '30',
      loginBackgroundBlur: '4',
    });
    onHost('mail.example.com', { 'x-nonce': 'n0nce' });
    const { html, css, nonce } = await backdrop();
    expect(css).toBe(':root{--login-bg-image:url("/api/admin/branding/loginBackgroundLightUrl.jpg?v=3");--login-bg-dim:0.3;--login-bg-blur:4px}');
    expect(nonce).toBe('n0nce');
    expect(html['data-login-layout']).toBe('split');
    expect(html['data-login-bg']).toBe('image');
  });

  it("lets a domain's branding override the default, key by key", async () => {
    withConfig({
      loginBackgroundLightUrl: '/default.jpg',
      loginBackgroundDim: '30',
      domainBranding: [
        { host: 'brand.example.com', loginBackgroundLightUrl: '/brand.jpg', loginLayout: 'split' },
      ],
    });
    onHost('brand.example.com');
    let result = await backdrop();
    expect(result.css).toBe(':root{--login-bg-image:url("/brand.jpg");--login-bg-dim:0.3;--login-bg-blur:0px}');
    expect(result.html['data-login-layout']).toBe('split');

    onHost('mail.example.com');
    result = await backdrop();
    expect(result.css).toBe(':root{--login-bg-image:url("/default.jpg");--login-bg-dim:0.3;--login-bg-blur:0px}');
    expect(result.html['data-login-layout']).toBeUndefined();
  });

  it('drops a picture URL that is not a path or http(s)', async () => {
    withConfig({ loginBackgroundLightUrl: 'javascript:alert(1)' });
    const { html, css } = await backdrop();
    expect(css).toBeNull();
    expect(html['data-login-bg']).toBeUndefined();
  });
});

describe('root layout parent-origin meta tag', () => {
  async function parentOrigin(): Promise<string | null> {
    const meta = find(await RootLayout({ children: null }), (el) => el.type === 'meta' && el.props.name === 'parent-origin');
    return meta ? meta.props.content ?? '' : null;
  }

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('uses the origin saved in the admin console', async () => {
    withConfig({ parentOrigin: 'https://portal.example.com' });
    expect(await parentOrigin()).toBe('https://portal.example.com');
    expect(mockGet).toHaveBeenCalledWith('parentOrigin', '');
  });

  it('prefers the admin value over NEXT_PUBLIC_PARENT_ORIGIN', async () => {
    vi.stubEnv('NEXT_PUBLIC_PARENT_ORIGIN', 'https://env.example.com');
    withConfig({ parentOrigin: 'https://admin.example.com' });
    expect(await parentOrigin()).toBe('https://admin.example.com');
  });

  it('omits the tag when no parent origin is configured', async () => {
    expect(await parentOrigin()).toBeNull();
  });
});

// The fonts the admin listed for themes (#1277).
describe('root layout theme fonts', () => {
  beforeEach(() => {
    onHost('mail.example.com', { 'x-nonce': 'abc123' });
  });

  const fonts = () => render('theme-fonts');

  it('adds nothing when the admin listed no fonts', async () => {
    expect((await fonts()).css).toBeNull();
  });

  it('writes the @font-face rules for the listed fonts, with the page nonce', async () => {
    withConfig({
      themeFonts: [
        { family: 'Source Sans 3', src: '/brand/fonts/ss3.woff2', weight: '200 900' },
        { family: 'Source Sans 3', src: '/brand/fonts/ss3-italic.woff2', weight: '200 900', style: 'italic' },
      ],
    });
    const { css, nonce } = await fonts();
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
    const { css } = await fonts();
    expect(css).not.toContain('tracker.example.net');
    expect(css).toContain('"Brand"');
  });

  it('adds nothing for a value that is not a list', async () => {
    withConfig({ themeFonts: null });
    expect((await fonts()).css).toBeNull();
  });
});

describe('root layout language', () => {
  it.each([
    ['/ar/files/de', 'ar', 'rtl'],
    // A folder named like a language is not the page's language.
    ['/files/ar', 'en', 'ltr'],
  ])('%s starts in %s', async (path, lang, dir) => {
    onHost('mail.example.com', { 'x-pathname': path });
    const { html } = await render('brand-palette');
    expect(html).toMatchObject({ lang, dir });
  });
});
