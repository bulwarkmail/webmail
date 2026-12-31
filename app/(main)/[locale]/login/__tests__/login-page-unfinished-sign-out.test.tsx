import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A sign-out whose cookies are still in the browser: the page finishes it, and
// says so when it can't.

vi.mock('next/navigation', () => ({
  useParams: () => ({ locale: 'en' }),
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/login',
}));
vi.mock('@/hooks/use-config', () => ({
  useConfig: () => ({ appName: 'Webmail', isLoading: false, error: null, jmapServerUrl: 'https://mail.example.org', jmapServers: [], loginShowHeading: true }),
}));

const { default: LoginPage } = await import('../page');
const { noteSignOut, unfinishedSlots } = await import('@/lib/auth/unfinished-sign-out');

let refused: boolean;
const deletes = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'DELETE').length;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  refused = true;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => (init?.method === 'DELETE' && refused ? new Response(null, { status: 502 }) : Response.json({}))));
});
afterEach(() => vi.unstubAllGlobals());

async function open() {
  render(<LoginPage />);
  await screen.findByLabelText('username_label', {}, { timeout: 10_000 });
}

describe('an unfinished sign-out on the login page', () => {
  it('is said when it can\'t be finished, and goes once another try works', async () => {
    noteSignOut('all');
    await open();
    const message = await screen.findByTestId('login-unfinished-sign-out', {}, { timeout: 5_000 });
    expect(message).toHaveTextContent('sign_out_unfinished');
    refused = false;
    const again = screen.getByRole('button', { name: 'sign_out_again' });
    await waitFor(() => expect(again).toBeEnabled());
    fireEvent.click(again);
    await waitFor(() => expect(screen.queryByTestId('login-unfinished-sign-out')).toBeNull());
    expect(unfinishedSlots()).toEqual([]);
  }, 30_000);

  it('is finished without a word when the server lets it', async () => {
    refused = false;
    noteSignOut('all');
    await open();
    await waitFor(() => expect(unfinishedSlots()).toEqual([]));
    expect(screen.queryByTestId('login-unfinished-sign-out')).toBeNull();
  }, 30_000);

  it('isn\'t there otherwise: nothing is asked and nothing said', async () => {
    await open();
    await act(async () => {});
    expect(deletes()).toBe(0);
    expect(screen.queryByTestId('login-unfinished-sign-out')).toBeNull();
  }, 30_000);
});
