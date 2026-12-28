// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setNoThirdPartyTraffic } from '@/lib/third-party-mode';
import { useSettingsStore } from '@/stores/settings-store';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key),
}));
const { BrandVerifiedBadge } = await import('../brand-verified-badge');
const { Avatar } = await import('@/components/ui/avatar');
const { useFaviconRefreshStore } = await import('@/stores/favicon-refresh-store');

// The check mark says what was looked up: a certified logo of the organisational domain stands for a
// name below it as /api/bimi decided, and the explanation names the domain it was found at.

const answers: Record<string, unknown> = {};
const requests = vi.fn(async (url: unknown) => new Response(JSON.stringify(answers[String(url)] ?? { status: 'none' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
const ask = (query: string) => `/api/bimi?${query}&format=json`;

beforeEach(() => {
  requests.mockClear();
  useFaviconRefreshStore.getState().refresh();
  useFaviconRefreshStore.setState({ refreshedAt: 0 });
  vi.stubGlobal('fetch', requests);
  setNoThirdPartyTraffic(false);
  useSettingsStore.setState({ senderFavicons: true });
});
afterEach(cleanup);

describe('the verified badge for a domain below an organisational one', () => {
  it('names the domain the logo was found at when the certificate names no organisation', async () => {
    answers[ask('domain=named.brand.example')] = { status: 'verified', domain: 'brand.example' };
    render(<BrandVerifiedBadge domain="named.brand.example" />);
    expect((await screen.findByRole('button')).getAttribute('title')).toBe('verified {"organization":"brand.example"}');
  });

  it('follows the answer about the domain itself once that may be asked', async () => {
    answers[ask('domain=declines.brand.example')] = { status: 'verified', organization: 'Brand Ltd', issuer: 'Mark CA', domain: 'brand.example' };
    const { rerender } = render(<BrandVerifiedBadge domain="declines.brand.example" />);
    fireEvent.click(await screen.findByRole('button'));
    expect(requests.mock.calls.map(([url]) => url)).toEqual([ask('domain=declines.brand.example')]);
    // The domain itself shows no logo: neither does its mail.
    rerender(<BrandVerifiedBadge domain="declines.brand.example" exact />);
    await waitFor(() => expect(screen.queryByRole('button')).toBeNull());
    expect(requests.mock.calls.map(([url]) => url)).toEqual([ask('domain=declines.brand.example'), ask('domain=declines.brand.example&exact=1')]);
  });

  it('says nothing for a logo that no certificate backs', async () => {
    answers[ask('domain=plain.brand.example')] = { status: 'self-asserted', domain: 'brand.example' };
    render(<BrandVerifiedBadge domain="plain.brand.example" />);
    await waitFor(() => expect(requests).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('asks again for the next message when there was no answer', async () => {
    const busy = ask('domain=busy.brand.example');
    answers[busy] = { status: 'none', notNow: true };
    const view = render(<BrandVerifiedBadge domain="busy.brand.example" />);
    await waitFor(() => expect(requests).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 10));
    view.unmount();
    answers[busy] = { status: 'verified', domain: 'brand.example' };
    render(<BrandVerifiedBadge domain="busy.brand.example" />);
    expect(await screen.findByRole('button')).toBeTruthy();
  });
});

describe('a domain known to have no logo of its own', () => {
  const verified = { status: 'verified', organization: 'Brand Ltd', domain: 'brand.example' };
  const badge = () => document.querySelector('[data-brand-verified]');
  const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));

  it('gets no check mark in its next message either, after the badge was told', async () => {
    answers[ask('domain=told.brand.example')] = verified;
    const { rerender, unmount } = render(<BrandVerifiedBadge domain="told.brand.example" />);
    await waitFor(() => expect(badge()).not.toBeNull());
    rerender(<BrandVerifiedBadge domain="told.brand.example" exact />);
    await waitFor(() => expect(badge()).toBeNull());
    // Its pictures are held back again: the same message, then the next one.
    rerender(<BrandVerifiedBadge domain="told.brand.example" />);
    await settled();
    expect(badge()).toBeNull();
    unmount();
    render(<BrandVerifiedBadge domain="told.brand.example" />);
    await settled();
    expect(badge()).toBeNull();
    // A refresh of the sender icons asks anew.
    answers['/api/bimi?domain=told.brand.example&v=5&format=json'] = verified;
    act(() => { useFaviconRefreshStore.getState().refresh(); useFaviconRefreshStore.setState({ refreshedAt: 5 }); });
    await waitFor(() => expect(badge()).not.toBeNull());
  });

  it('loses the check mark on screen when an avatar is told', async () => {
    answers[ask('domain=shown.brand.example')] = verified;
    answers[ask('domain=shown.brand.example&exact=1')] = verified;
    render(<BrandVerifiedBadge domain="shown.brand.example" />);
    await waitFor(() => expect(badge()).not.toBeNull());
    const { container } = render(<Avatar name="Brand" email="a@shown.brand.example" brandDomain="shown.brand.example" brandExact />);
    const img = container.querySelector('img')!;
    Object.defineProperty(img, 'naturalWidth', { value: 1 });
    fireEvent.load(img);
    expect(badge()).toBeNull();
  });

  it('is not one that could not be looked up just now', async () => {
    answers[ask('domain=later.brand.example')] = verified;
    answers[ask('domain=later.brand.example&exact=1')] = { status: 'none', notNow: true };
    const { rerender } = render(<BrandVerifiedBadge domain="later.brand.example" exact />);
    await settled();
    expect(badge()).toBeNull();
    rerender(<BrandVerifiedBadge domain="later.brand.example" />);
    await waitFor(() => expect(badge()).not.toBeNull());
  });

  it('leaves a domain with a certified logo of its own the check mark, also where it may not be asked itself', async () => {
    answers[ask('domain=own.brand.example&exact=1')] = { ...verified, domain: 'own.brand.example' };
    answers[ask('domain=own.brand.example&known=1')] = { ...verified, domain: 'own.brand.example' };
    const { rerender } = render(<BrandVerifiedBadge domain="own.brand.example" exact />);
    await waitFor(() => expect(badge()).not.toBeNull());
    rerender(<BrandVerifiedBadge domain="own.brand.example" />);
    await settled();
    expect(badge()).not.toBeNull();
    expect(requests.mock.calls.map(([url]) => url)).toContain(ask('domain=own.brand.example&known=1'));
  });
});
