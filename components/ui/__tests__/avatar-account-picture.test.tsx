import { act, render, waitFor, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Avatar } from '../avatar';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { setNoThirdPartyTraffic } from '@/lib/third-party-mode';
import { PICTURE_RETRY_MS, resetAccountPictures } from '@/hooks/use-account-picture';

// #2118: the photo the identity provider gave in the OpenID `picture` claim
// shows on the signed-in account's own address.

const PICTURE = 'https://id.example.com/photos/me.jpg';

function account(authMode: AccountEntry['authMode']): AccountEntry {
  return { id: 'me@mail.example', email: 'me@example.com', username: 'me', avatarColor: '#0d9488', cookieSlot: 2, authMode } as AccountEntry;
}

const img = (container: HTMLElement) => container.querySelector('img');

describe('the identity provider photo', () => {
  const fetchMock = vi.fn(async (_input: string, _init?: RequestInit) => new Response(JSON.stringify({ picture: PICTURE }), { headers: { 'Content-Type': 'application/json' } }));
  // The app asks for its config too; only the picture questions count here.
  const pictureRequests = () => fetchMock.mock.calls.map(([input]) => input).filter((input) => input.startsWith('/api/auth/token/picture'));

  beforeEach(() => {
    resetAccountPictures();
    fetchMock.mockClear();
    vi.stubGlobal('fetch', fetchMock);
    useAccountStore.setState({ accounts: [account('oauth')] });
  });

  afterEach(() => {
    useAccountStore.setState({ accounts: [] });
    setNoThirdPartyTraffic(false);
    resetAccountPictures();
    vi.unstubAllGlobals();
  });

  it("shows on the account's own address, asked for once per account", async () => {
    const { container } = render(
      <>
        <Avatar name="Me" email="Me@Example.com" />
        <Avatar name="Me" email="me@example.com" disableFavicon />
      </>,
    );
    await waitFor(() => expect(container.querySelectorAll(`img[src="${PICTURE}"]`)).toHaveLength(2));
    expect(pictureRequests()).toEqual(['/api/auth/token/picture?slot=2']);
  });

  it('comes before the brand logo', async () => {
    const { container } = render(<Avatar name="Me" email="me@example.com" brandDomain="example.com" />);
    await waitFor(() => expect(img(container)?.getAttribute('src')).toBe(PICTURE));
  });

  it("leaves the user's own contact photo first", async () => {
    const { container } = render(<Avatar name="Me" email="me@example.com" contactPhoto={{ uri: 'data:image/jpeg;base64,/9j/' }} />);
    await waitFor(() => expect(pictureRequests()).toHaveLength(1));
    expect(img(container)?.getAttribute('src')).toBe('data:image/jpeg;base64,/9j/');
  });

  it('is not asked for an account signed in with a password', () => {
    useAccountStore.setState({ accounts: [account('basic')] });
    const { container } = render(<Avatar name="Me" email="me@example.com" disableFavicon />);
    expect(pictureRequests()).toEqual([]);
    expect(img(container)).toBeNull();
  });

  it('is not shown on another address', async () => {
    const { container } = render(<Avatar name="Ann" email="ann@example.com" disableFavicon />);
    await new Promise((r) => setTimeout(r, 20));
    expect(pictureRequests()).toEqual([]);
    expect(img(container)).toBeNull();
  });

  it('gives way to the initials with no third-party traffic', async () => {
    setNoThirdPartyTraffic(true);
    const { container } = render(<Avatar name="Me" email="me@example.com" disableFavicon />);
    await waitFor(() => expect(pictureRequests()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(img(container)).toBeNull();
    expect(container.textContent).toBe('ME');
  });

  it('gives way to the initials when it does not load', async () => {
    const { container } = render(<Avatar name="Me" email="me@example.com" disableFavicon />);
    await waitFor(() => expect(img(container)?.getAttribute('src')).toBe(PICTURE));
    fireEvent.error(img(container)!);
    expect(img(container)).toBeNull();
    expect(container.textContent).toBe('ME');
  });

  it('is asked for again after a request that failed', async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockResolvedValueOnce(new Response('', { status: 503 }));
      const { container } = render(<Avatar name="Me" email="me@example.com" disableFavicon />);
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(img(container)).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(PICTURE_RETRY_MS));
      expect(img(container)?.getAttribute('src')).toBe(PICTURE);
    } finally {
      vi.useRealTimers();
    }
  });
});
