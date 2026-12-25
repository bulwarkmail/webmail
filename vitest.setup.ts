import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, vi } from 'vitest';
import { setNoThirdPartyTraffic } from '@/lib/third-party-mode';
import { LIVE_REGION_IDS } from '@/lib/announce';

// Every toast is also read out through the app-wide live regions
// (lib/announce), so its title is in the page twice for a few seconds.
// Text queries look at what is on screen; tests of the announcements read
// the regions by id.
configure({
  defaultIgnore: `script, style, #${LIVE_REGION_IDS.polite}, #${LIVE_REGION_IDS.assertive}`,
});

// Provide a deterministic no-match matchMedia baseline for unit tests.
// jsdom 31 implements window.matchMedia against a 1024x768 virtual viewport,
// while tests assume no media query matches unless they explicitly stub it
// (and some tests spread the baseline result when overriding `matches`).
if (typeof window !== 'undefined') {
  window.matchMedia = (query: string): MediaQueryList => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }) as unknown as MediaQueryList;
}

// The page skeletons keep the server's markup un-hydrated
// (components/boot-skeleton/server-markup.tsx) and tell a server render by
// there being no window. jsdom has one, so a server render in a test says so.
vi.mock('react-dom/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-dom/server')>();
  const asServer = <A extends unknown[], R>(render: (...args: A) => R) => (...args: A): R => {
    const g = globalThis as { __bulwarkServerRender?: boolean };
    const before = g.__bulwarkServerRender;
    g.__bulwarkServerRender = true;
    try { return render(...args); } finally { g.__bulwarkServerRender = before; }
  };
  return { ...actual, renderToString: asServer(actual.renderToString), renderToStaticMarkup: asServer(actual.renderToStaticMarkup) };
});

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => 'en',
  useFormatter: () => ({
    dateTime: (d: Date | string) => String(d),
    relativeTime: (d: Date | string) => String(d),
    number: (n: number) => String(n),
  }),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
  useParams: () => ({ locale: 'en' }),
  usePathname: () => '/en',
  useSelectedLayoutSegment: () => null,
}));

vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/en',
  Link: ({ children }: { children: React.ReactNode }) => children,
}));

// The browser treats the no-third-party mode as on until the config says
// otherwise (#903). Tests start from a config that says off; the tests of
// the mode set it themselves.
beforeEach(() => {
  setNoThirdPartyTraffic(false);
});

afterEach(() => {
  cleanup();
});

// A page can start loading a part of itself that the test never waits for:
// the mail page warms the reader, composer and file preview once its rows are
// up. An import still on its way when the file's environment is torn down
// fails the run with an EnvironmentTeardownError, after every test passed
// (#2095). Once per file, after its last test, the imports it started are let
// to finish: a wait per test cost a timer tick each (about 15 ms on Windows).
// The wait is bounded, so an import that never settles can't hold the file
// until the hook times out; it then fails at teardown, as before. A rejected
// import still rejects for whoever started it.
const IMPORT_SETTLE_LIMIT_MS = 5000;
afterAll(async () => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    vi.dynamicImportSettled(),
    new Promise<void>((resolve) => { timer = setTimeout(resolve, IMPORT_SETTLE_LIMIT_MS); }),
  ]);
  clearTimeout(timer);
});
