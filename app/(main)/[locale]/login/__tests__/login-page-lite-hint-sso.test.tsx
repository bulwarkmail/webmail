import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// #1860: Lite on Stalwart, opened with ?login_hint= for an account whose
// domain signs in at an outside provider, showed "Sign in with SSO" and
// waited for a click. It now starts that sign-in once.

vi.stubEnv('NEXT_PUBLIC_BULWARK_LITE', '1');
vi.stubEnv('NEXT_PUBLIC_LITE_TARGET', 'stalwart');

const hint = { value: 'alice@example.com' };

vi.mock('next/navigation', () => ({
  useParams: () => ({ locale: 'en' }),
  useSearchParams: () => new URLSearchParams(hint.value ? { login_hint: hint.value } : {}),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/login',
}));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/login',
  Link: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/hooks/use-config', () => ({
  useConfig: () => ({
    appName: 'Webmail',
    isLoading: false,
    error: null,
    jmapServerUrl: 'https://mail.example.com',
    jmapServers: [],
    oauthEnabled: false,
    oauthOnly: false,
    autoSsoEnabled: false,
  }),
}));

// Every answer the page asks for, so a test can wait for the page to have it.
const discoveries: Promise<unknown>[] = [];
vi.mock('@/lib/auth/lite-oauth', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/auth/lite-oauth')>();
  return {
    ...real,
    liteDiscoverOAuth: (...args: Parameters<typeof real.liteDiscoverOAuth>) => {
      const answer = real.liteDiscoverOAuth(...args);
      discoveries.push(answer);
      return answer;
    },
  };
});

const { default: LoginPage } = await import('../page');

/** What Stalwart relays for a domain whose directory is an outside OpenID provider. */
const PROVIDER = {
  issuer: 'https://id.example.org',
  authorization_endpoint: 'https://id.example.org/authorize',
  token_endpoint: 'https://id.example.org/token',
  scopes_supported: ['openid', 'offline_access'],
};
/** What it answers for a domain it signs in itself. */
const OWN = {
  issuer: 'https://mail.example.com',
  authorization_endpoint: 'https://mail.example.com/login',
  token_endpoint: 'https://mail.example.com/auth/token',
  scopes_supported: ['openid', 'offline_access'],
};

let discovered: string[];
// Discovery answers are cached per address for the page's lifetime
// (lib/auth/lite-oauth.ts), so each test signs in a different one.
let next = 0;
const address = () => `user${++next}@example.com`;

function serve(document: object) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/discover/')) {
      discovered.push(url);
      return new Response(JSON.stringify(document), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    // Stalwart's own metadata, which tells its own sign-in from an outside one.
    if (url.startsWith('https://mail.example.com/.well-known/')) {
      return new Response(JSON.stringify(OWN), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('not found', { status: 404 });
  }));
}

beforeEach(() => {
  // Only the page's pause before it asks Stalwart; the rest runs on real time.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  discovered = [];
  discoveries.length = 0;
  hint.value = address();
  sessionStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

afterAll(() => {
  vi.unstubAllEnvs();
});

const started = () => sessionStorage.getItem('oauth_state') !== null;

/** The form turned into the SSO button and the page left it to the user: a start would have disabled it. */
function notStarted(submit: HTMLElement) {
  expect(submit).toHaveTextContent('sign_in_sso');
  expect(submit).not.toBeDisabled();
  expect(started()).toBe(false);
}

/**
 * The page asked Stalwart who signs the account in (after its 600 ms pause
 * in typing), had the answer and acted on it.
 */
async function settled() {
  await vi.waitFor(async () => {
    await act(() => vi.advanceTimersByTimeAsync(600));
    expect(discoveries.length).toBeGreaterThan(0);
  });
  await act(async () => {
    await Promise.all(discoveries);
  });
  return screen.getByTestId('login-submit');
}

describe('Lite: a login_hint for an account at an outside provider', () => {
  it('starts the provider sign-in without a click', async () => {
    serve(PROVIDER);
    render(<LoginPage />);
    await settled();
    await vi.waitFor(() => expect(started()).toBe(true));
    expect(discovered[0]).toBe(`https://mail.example.com/api/discover/${encodeURIComponent(hint.value)}`);
  });

  it('keeps the password form for an account Stalwart signs in itself', async () => {
    serve(OWN);
    render(<LoginPage />);
    const submit = await settled();
    expect(submit).toHaveTextContent('sign_in');
    expect(submit).not.toHaveTextContent('sign_in_sso');
    expect(started()).toBe(false);
  });

  it('waits for a click after a sign-out on purpose', async () => {
    sessionStorage.setItem('signed_out', String(Date.now() - 5_000));
    serve(PROVIDER);
    render(<LoginPage />);
    notStarted(await settled());
  });

  it('waits for a click right after the last attempt, so a failed one cannot loop', async () => {
    sessionStorage.setItem('sso_attempted', String(Date.now() - 1_000));
    serve(PROVIDER);
    render(<LoginPage />);
    notStarted(await settled());
  });

  it('waits for a click when the address was typed, not handed over', async () => {
    hint.value = '';
    serve(PROVIDER);
    render(<LoginPage />);
    fireEvent.change(document.getElementById('username')!, { target: { value: address() } });
    notStarted(await settled());
  });
});
