import { render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTranslator } from 'use-intl/core';
import en from '@/locales/en/common.json';
import { DashboardPage, licenceAttention } from '@/app/(main)/admin/_pages/dashboard';
import type { InstalledLicenseView, LicenseAdminStatus } from '@/lib/license/types';

// The overview's text in English, so the assertions read what an admin reads.
vi.mock('next-intl', async () => {
  const { createTranslator: create } = await import('use-intl/core');
  const messages = (await import('@/locales/en/common.json')).default;
  return { useTranslations: (namespace: 'admin.dashboard') => create({ locale: 'en', messages, namespace }) };
});

const t = createTranslator({ locale: 'en', messages: en, namespace: 'admin.dashboard' }) as unknown as (key: string, values?: Record<string, string | number>) => string;

type Attention = Pick<LicenseAdminStatus, 'license' | 'users' | 'sync'>;

function licence(over: Partial<InstalledLicenseView> = {}): InstalledLicenseView {
  return {
    v: 1, id: 'lic_Abcdef0123456789', customer: 'Example GmbH', plan: 'standard', seats: 250,
    hosts: [], entitlements: ['advisories', 'support'],
    issuedAt: '2026-12-01T00:00:00.000Z', validFrom: '2026-12-01T00:00:00.000Z', validUntil: '2027-12-15T00:00:00.000Z',
    validity: 'active', daysLeft: 200, testKey: false, hostCovered: true, cancelled: false, renews: false,
    ...over,
  };
}

function state(over: { license?: InstalledLicenseView | null; over?: number; sync?: Partial<Attention['sync']> } = {}): Attention {
  return {
    license: over.license === undefined ? licence() : over.license,
    users: { total: 240 + (over.over ?? 0), active7d: 100, seats: 250, over: over.over ?? 0 },
    sync: {
      enabled: true, source: 'file', setting: 'on', lastSyncAt: '2026-12-06T08:00:00.000Z', lastSyncOk: true,
      lastSyncError: null, nextScheduledAt: null, ...over.sync,
    },
  };
}

describe('licenceAttention (admin overview)', () => {
  it('says nothing without a licence, before it loaded, and while all is well', () => {
    expect(licenceAttention(null, t)).toBeNull();
    expect(licenceAttention(state({ license: null, over: 13 }), t)).toBeNull();
    expect(licenceAttention(state(), t)).toBeNull();
    expect(licenceAttention(state({ license: licence({ daysLeft: 31 }) }), t)).toBeNull();
  });

  it('names an expired licence and says nothing is switched off', () => {
    expect(licenceAttention(state({ license: licence({ validity: 'expired', daysLeft: -3 }) }), t))
      .toBe('Licence: expired. Nothing is switched off.');
  });

  it('names a licence that ends within 30 days', () => {
    expect(licenceAttention(state({ license: licence({ daysLeft: 30 }) }), t)).toBe('Licence: ends in 30 days. Nothing is switched off.');
    expect(licenceAttention(state({ license: licence({ daysLeft: 1 }) }), t)).toBe('Licence: ends in 1 day. Nothing is switched off.');
  });

  it('says nothing about the end of a licence that renews by itself, as one paid monthly does all month', () => {
    expect(licenceAttention(state({ license: licence({ daysLeft: 20, renews: true }) }), t)).toBeNull();
    // Once it did run out, it is said whatever the last sync promised.
    expect(licenceAttention(state({ license: licence({ validity: 'expired', daysLeft: -1, renews: true }) }), t))
      .toBe('Licence: expired. Nothing is switched off.');
  });

  it('names more users than licensed', () => {
    expect(licenceAttention(state({ over: 13 }), t)).toBe('Licence: 13 users more than licensed. Nothing is switched off.');
    expect(licenceAttention(state({ over: 1 }), t)).toBe('Licence: 1 user more than licensed. Nothing is switched off.');
  });

  it('names a failed sync, unless the sync was switched off since', () => {
    expect(licenceAttention(state({ sync: { lastSyncOk: false, lastSyncError: 'fetch failed' } }), t))
      .toBe('Licence: the last sync failed. Nothing is switched off.');
    expect(licenceAttention(state({ sync: { lastSyncOk: false, enabled: false, setting: 'off' } }), t)).toBeNull();
    expect(licenceAttention(state({ sync: { lastSyncOk: null, lastSyncAt: null } }), t)).toBeNull();
  });

  it('puts several reasons on one line', () => {
    expect(licenceAttention(state({ license: licence({ validity: 'expired', daysLeft: -3 }), over: 13, sync: { lastSyncOk: false } }), t))
      .toBe('Licence: expired, 13 users more than licensed, the last sync failed. Nothing is switched off.');
  });
});

describe('the overview', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  function stubFetch(license: Attention): void {
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const body = String(input).includes('/api/admin/license') ? license : {};
      return new Response(JSON.stringify(body), { status: 200 });
    }));
  }

  it('lists a licence that needs attention, with a link to its page', async () => {
    stubFetch(state({ over: 13 }));
    render(<DashboardPage />);
    const item = await waitFor(() => {
      const found = screen.getAllByTestId('overview-warning').find((el) => el.textContent?.includes('Licence:'));
      expect(found).toBeTruthy();
      return found!;
    });
    expect(item.textContent).toContain('13 users more than licensed. Nothing is switched off.');
    expect((within(item).getByRole('link', { name: 'Open Licence' }) as HTMLAnchorElement).getAttribute('href')).toBe('/admin/license');
  });

  it('lists nothing about a licence that is fine', async () => {
    stubFetch(state());
    render(<DashboardPage />);
    // The other warnings come from the same load, so they mark its end.
    await screen.findAllByTestId('overview-warning');
    expect(screen.queryByText(/Licence:/)).toBeNull();
  });
});
