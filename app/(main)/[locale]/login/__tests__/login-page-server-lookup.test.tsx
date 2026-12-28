import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A server of one's own (ALLOW_CUSTOM_JMAP_ENDPOINT): the email address comes first,
// the server is looked up from it, and the field for it only opens when nothing is
// found. A host typed without https:// works.

vi.mock('next/navigation', () => ({
  useParams: () => ({ locale: 'en' }),
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/login',
}));

const configOverrides = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('@/hooks/use-config', () => ({
  useConfig: () => ({
    appName: 'Webmail',
    isLoading: false,
    error: null,
    jmapServerUrl: '',
    jmapServers: [],
    oauthEnabled: false,
    oauthOnly: false,
    allowCustomJmapEndpoint: true,
    loginShowHeading: true,
    loginShowSubtitle: true,
    loginShowTotp: true,
    ...configOverrides.value,
  }),
}));

const { default: LoginPage } = await import('../page');
const { useAuthStore } = await import('@/stores/auth-store');
const { useAccountStore } = await import('@/stores/account-store');

let found: Record<string, string | null>;
let lookups: string[];
let lookupStatus: number;
const login = vi.fn(async (..._args: unknown[]) => false);

beforeEach(() => {
  configOverrides.value = {};
  found = {};
  lookups = [];
  lookupStatus = 200;
  login.mockClear();
  useAuthStore.setState({ login: login as never, error: null, isLoading: false });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/auth/discover-server')) {
      const email = JSON.parse(String(init?.body)).email as string;
      lookups.push(email);
      const domain = email.split('@')[1];
      return new Response(JSON.stringify({ serverUrl: lookupStatus === 200 ? found[domain] ?? null : null }), { status: lookupStatus });
    }
    return new Response('{}', { status: 200 });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const email = () => document.getElementById('username') as HTMLInputElement;
const serverField = () => document.getElementById('jmap-endpoint') as HTMLInputElement | null;
const form = () => email().closest('form')!;

/**
 * Runs `typing`, then the page's pause in typing before it looks the server
 * up (600 ms), on fake time. Only that: waitFor and the rest run on real time.
 */
async function thenPause(typing: () => void, ms = 600) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    typing();
    await act(() => vi.advanceTimersByTimeAsync(ms));
  } finally {
    vi.useRealTimers();
  }
}

function fill(address: string) {
  fireEvent.change(email(), { target: { value: address } });
  fireEvent.change(document.getElementById('password')!, { target: { value: 'secret' } });
}

const typeAddress = (address: string) => thenPause(() => fill(address));

describe('a second address on a domain already signed in here', () => {
  afterEach(() => useAccountStore.setState({ accounts: [] }));

  it('goes to that account\'s server without a lookup, and Change still offers another', async () => {
    useAccountStore.setState({
      accounts: [{ id: 'a', label: 'sam@example.net', serverUrl: 'https://stalwart.example.net', username: 'sam@example.net', email: 'sam@example.net', authMode: 'basic', cookieSlot: 0, rememberMe: true, displayName: 'Sam', avatarColor: '#000', lastLoginAt: 0, isConnected: true, hasError: false, isDefault: true }] as never,
    });
    render(<LoginPage />);
    await typeAddress('kim@example.net');
    expect(await screen.findByTestId('login-server-found', {}, { timeout: 5000 })).toHaveTextContent('server_found');
    expect(serverField()).toBeNull();
    fireEvent.click(screen.getByTestId('login-server-change'));
    expect(serverField()!.value).toBe('stalwart.example.net');
    fireEvent.change(serverField()!, { target: { value: 'other.example.net' } });
    fireEvent.submit(form());
    await waitFor(() => expect(login).toHaveBeenCalled());
    expect(login.mock.calls[0][0]).toBe('https://other.example.net');
    expect(lookups).toEqual([]);
  });
});

describe('sign-in to a server of one\'s own', () => {
  it('asks for the email address first, with no server field and no CORS line', async () => {
    render(<LoginPage />);
    await waitFor(() => expect(email()).not.toBeNull(), { timeout: 10000 });
    expect(serverField()).toBeNull();
    expect(screen.queryByText('jmap_endpoint_cors_hint')).toBeNull();
    expect(document.activeElement).toBe(email());
  });

  it('finds the server from the address and signs in there', async () => {
    found['example.org'] = 'https://mail.example.org';
    render(<LoginPage />);
    await typeAddress('sam@example.org');
    expect(await screen.findByTestId('login-server-found', {}, { timeout: 5000 })).toHaveTextContent('server_found');
    expect(serverField()).toBeNull();
    fireEvent.submit(form());
    await waitFor(() => expect(login).toHaveBeenCalled());
    expect(login.mock.calls[0][0]).toBe('https://mail.example.org');
    expect(lookups).toEqual(['sam@example.org']);
  });

  it('opens the field when nothing is found, and takes a host without https://', async () => {
    render(<LoginPage />);
    await typeAddress('sam@example.net');
    await waitFor(() => expect(serverField()).not.toBeNull(), { timeout: 5000 });
    expect(serverField()!.type).toBe('text');
    expect(screen.getByTestId('login-server-not-found')).toBeInTheDocument();
    // The CORS hint waits behind "Having trouble?".
    expect(screen.getByTestId('login-server-trouble').tagName).toBe('DETAILS');
    fireEvent.change(serverField()!, { target: { value: 'mail.example.net' } });
    fireEvent.submit(form());
    await waitFor(() => expect(login).toHaveBeenCalled());
    expect(login.mock.calls[0][0]).toBe('https://mail.example.net');
  });

  it('drops the not-found hint once a server is typed, and brings it back when the field is emptied', async () => {
    render(<LoginPage />);
    await typeAddress('sam@example.net');
    await waitFor(() => expect(serverField()).not.toBeNull(), { timeout: 5000 });
    expect(screen.getByTestId('login-server-not-found')).toBeInTheDocument();
    fireEvent.change(serverField()!, { target: { value: 'mail.example.net' } });
    expect(screen.queryByTestId('login-server-not-found')).toBeNull();
    fireEvent.change(serverField()!, { target: { value: '' } });
    expect(screen.getByTestId('login-server-not-found')).toBeInTheDocument();
  });

  it('signing in before the lookup ends waits for it', async () => {
    found['example.org'] = 'https://mail.example.org';
    render(<LoginPage />);
    fill('sam@example.org');
    fireEvent.submit(form());
    await waitFor(() => expect(login).toHaveBeenCalled());
    expect(login.mock.calls[0][0]).toBe('https://mail.example.org');
  });

  it.each([
    ['asked for the server', ''],
    ['fell back to the admin\'s server', 'https://default.example.com'],
  ])('looks the server up again on Sign in when the lookup had failed and the page %s', async (_what, jmapServerUrl) => {
    configOverrides.value = { jmapServerUrl };
    found['example.org'] = 'https://mail.example.org';
    lookupStatus = 503;
    render(<LoginPage />);
    await typeAddress('sam@example.org');
    await waitFor(() => expect(jmapServerUrl ? screen.queryByTestId('login-server-found') : serverField()).not.toBeNull(), { timeout: 5000 });
    lookupStatus = 200;
    fireEvent.submit(form());
    await waitFor(() => expect(login).toHaveBeenCalled());
    expect(login.mock.calls[0][0]).toBe('https://mail.example.org');
    expect(lookups).toHaveLength(2);
  });

  it('uses the admin\'s server when the lookup finds nothing', async () => {
    configOverrides.value = { jmapServerUrl: 'https://default.example.com' };
    render(<LoginPage />);
    await typeAddress('sam@example.net');
    expect(await screen.findByTestId('login-server-found', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(serverField()).toBeNull();
    fireEvent.submit(form());
    await waitFor(() => expect(login).toHaveBeenCalled());
    expect(login.mock.calls[0][0]).toBe('https://default.example.com');
  });

  it('marks the field and signs in nowhere when the server address is no address', async () => {
    render(<LoginPage />);
    await typeAddress('sam@example.net');
    await waitFor(() => expect(serverField()).not.toBeNull(), { timeout: 5000 });
    fireEvent.change(serverField()!, { target: { value: 'mail example' } });
    fireEvent.submit(form());
    expect(await screen.findByTestId('login-server-error')).toHaveTextContent('server_invalid');
    expect(serverField()).toHaveAttribute('aria-invalid', 'true');
    // Marked red, not only for screen readers.
    expect(serverField()!.className).toContain('aria-invalid:border-destructive');
    await waitFor(() => expect(document.activeElement).toBe(serverField()));
    expect(login).not.toHaveBeenCalled();
  });

  it('Change keeps the server in use and doesn\'t say it wasn\'t found', async () => {
    configOverrides.value = { jmapServerUrl: 'https://default.example.com' };
    render(<LoginPage />);
    await typeAddress('sam@example.net');
    fireEvent.click(await screen.findByTestId('login-server-change', {}, { timeout: 5000 }));
    await waitFor(() => expect(serverField()).not.toBeNull());
    expect(serverField()!.value).toBe('default.example.com');
    expect(screen.queryByTestId('login-server-not-found')).toBeNull();
    expect(screen.getByTestId('login-server-change-hint')).toHaveTextContent('server_change_hint');
    await waitFor(() => expect(document.activeElement).toBe(serverField()));
  });

  it('focuses the server field when it opens after the user left the address field', async () => {
    render(<LoginPage />);
    await thenPause(() => {
      fireEvent.change(email(), { target: { value: 'sam@example.net' } });
      // Tab went on to the (still empty) password field before the lookup ended.
      (document.getElementById('password') as HTMLInputElement).focus();
    });
    await waitFor(() => expect(serverField()).not.toBeNull(), { timeout: 5000 });
    await waitFor(() => expect(document.activeElement).toBe(serverField()));
  });

  it('leaves focus in the address field while the user is still typing there', async () => {
    render(<LoginPage />);
    await thenPause(() => {
      email().focus();
      fireEvent.change(email(), { target: { value: 'sam@example.net' } });
    });
    await waitFor(() => expect(serverField()).not.toBeNull(), { timeout: 5000 });
    expect(document.activeElement).toBe(email());
  });

  it('a wrong password focuses the password field with its text selected', async () => {
    found['example.org'] = 'https://mail.example.org';
    login.mockImplementation(async () => {
      useAuthStore.setState({ error: 'invalid_credentials', isLoading: false });
      return false;
    });
    render(<LoginPage />);
    await typeAddress('sam@example.org');
    const button = form().querySelector<HTMLButtonElement>('button[type=submit]')!;
    button.focus();
    fireEvent.submit(form());
    const password = document.getElementById('password') as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(password));
    expect(password.selectionStart).toBe(0);
    expect(password.selectionEnd).toBe('secret'.length);
    expect(password.className).toContain('aria-invalid:border-destructive');
    login.mockImplementation(async () => false);
  });

  it('keeps the access token behind "Other ways to sign in"', async () => {
    configOverrides.value = { loginShowTokenLogin: true };
    render(<LoginPage />);
    const toggle = await screen.findByTestId('login-token-toggle', {}, { timeout: 10000 });
    const other = screen.getByTestId('login-other-ways');
    expect(other.tagName).toBe('DETAILS');
    expect(other).toContainElement(toggle);
    expect(other.querySelector('summary')).toHaveTextContent('other_ways');
    fireEvent.click(toggle);
    // The way back to the password is in sight, not folded away.
    await waitFor(() => expect(screen.queryByTestId('login-other-ways')).toBeNull());
    expect(screen.getByTestId('login-token-toggle')).toHaveTextContent('password_toggle');
  });

  it('says plainly that Gmail can\'t be reached, and asks nothing', async () => {
    render(<LoginPage />);
    // Well past the pause after which any other address is looked up.
    await thenPause(() => fill('sam@gmail.com'), 2_000);
    expect(screen.getByTestId('login-provider-unsupported')).toHaveTextContent('provider_unsupported');
    expect(lookups).toEqual([]);
  });
});

// Lite never looks a server up, and keeps the field open: it starts with the
// configured server instead of an empty field.
it('Lite fills the configured server once and keeps edits, including an empty field', async () => {
  vi.stubEnv('NEXT_PUBLIC_BULWARK_LITE', '1');
  try {
    // IS_LITE is read when the modules load, so load the page again under Lite.
    vi.resetModules();
    configOverrides.value = { jmapServerUrl: 'https://mail.example.org' };
    const { default: LitePage } = await import('../page');
    render(<LitePage />);
    await waitFor(() => expect(serverField()).not.toBeNull(), { timeout: 10000 });
    expect(serverField()!.value).toBe('https://mail.example.org');
    fireEvent.change(serverField()!, { target: { value: 'other.example.org' } });
    expect(serverField()!.value).toBe('other.example.org');
    fireEvent.change(serverField()!, { target: { value: '' } });
    fireEvent.change(email(), { target: { value: 'sam@example.org' } });
    expect(serverField()!.value).toBe('');
  } finally {
    vi.unstubAllEnvs();
  }
});

describe('the page around the form', () => {
  it('the heading says "Sign in" unless the admin named the app', async () => {
    render(<LoginPage />);
    expect(await screen.findByRole('heading', { level: 1 }, { timeout: 10000 })).toHaveTextContent('sign_in');
  });

  it('the heading is the app\'s name when the admin gave one', async () => {
    configOverrides.value = { appName: 'Example Mail' };
    render(<LoginPage />);
    expect(await screen.findByRole('heading', { level: 1 }, { timeout: 10000 })).toHaveTextContent('Example Mail');
  });
});
