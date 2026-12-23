// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setNoThirdPartyTraffic } from '@/lib/third-party-mode';
import { useSettingsStore } from '@/stores/settings-store';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key),
}));
const { BrandVerifiedBadge } = await import('../brand-verified-badge');

// The check mark says what was looked up: a certified logo of the organisational domain stands for a
// name below it as /api/bimi decided, and the explanation names the domain it was found at.

const answers: Record<string, unknown> = {};
const requests = vi.fn(async (url: unknown) => new Response(JSON.stringify(answers[String(url)] ?? { status: 'none' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
const ask = (query: string) => `/api/bimi?${query}&format=json`;

beforeEach(() => {
  requests.mockClear();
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
