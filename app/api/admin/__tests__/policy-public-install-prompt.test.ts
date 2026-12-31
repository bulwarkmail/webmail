// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// The install card is on the login page too, so the policy a browser gets
// before anyone signs in has to say when Organisation > Devices > No install
// prompt is on (#1959). The mobile app needs to know before a password sign-in
// whether notifications go out without sender and subject. Nothing else of the
// organisation goes out.

vi.mock('@/lib/auth/instance-details', () => ({
  canSeeInstanceDetails: async () => false,
  signedInIdentity: async () => null,
}));

const policy = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: async () => {},
    get: (_key: string, fallback: unknown) => fallback,
    getPolicy: () => policy.value,
    getPolicyWithVersion: () => ({ policy: policy.value, version: 'v1' }),
  },
}));
vi.mock('@/lib/admin/session', () => ({
  requireAdminAuth: vi.fn(),
  getClientIP: () => '198.51.100.7',
}));
vi.mock('@/lib/admin/audit', () => ({ auditLog: vi.fn() }));

import { GET } from '@/app/api/admin/policy/route';

const BASE = { restrictions: {}, features: {}, defaults: {}, themePolicy: {}, forceEnabledPlugins: [], forceEnabledThemes: [] };

async function publicPolicy() {
  const res = await GET(new NextRequest('https://webmail.example/api/admin/policy'));
  expect(res.headers.get('x-bulwark-policy-scope')).toBe('public');
  return res.json();
}

describe('the public policy', () => {
  beforeEach(() => {
    policy.value = { ...BASE };
  });

  it('holds only the listed fields and known settings', async () => {
    policy.value = {
      ...BASE,
      note: 'internal',
      features: { debugModeEnabled: false, futureGate: true },
      restrictions: { fontSize: { locked: true, note: 'x' }, 'proofreading.vendor-check': { locked: true } },
      defaults: { externalContentPolicy: 'block', somethingElse: 'internal' },
      themePolicy: { disabledThemes: ['corp-old'], lockColorMode: true },
      forceEnabledThemes: ['builtin-onyx', 'corp-theme'],
    };
    const body = await publicPolicy();
    expect(body.note).toBeUndefined();
    expect(body.features.futureGate).toBeUndefined();
    expect(body.features.debugModeEnabled).toBe(false);
    expect(body.restrictions).toEqual({ fontSize: { locked: true } });
    expect(body.defaults).toEqual({ externalContentPolicy: 'block' });
    expect(body.themePolicy).toMatchObject({ disabledThemes: [], lockColorMode: true });
    expect(body.forceEnabledThemes).toEqual(['builtin-onyx']);
  });

  it('carries No install prompt when it is on for everyone', async () => {
    policy.value = {
      ...BASE,
      organisation: {
        devices: { noInstallPrompt: true, noDownloads: true },
        disclaimer: { html: '<p>Acme GmbH</p>', text: 'Acme GmbH' },
      },
    };
    const body = await publicPolicy();
    expect(body.organisation).toEqual({ devices: { noInstallPrompt: true, pushWithoutContent: false } });
  });

  it.each([true, false, undefined])('says whether push goes without content (%s), and nothing else of the organisation', async (pushWithoutContent) => {
    const before = Object.keys(await publicPolicy()).sort();
    policy.value = {
      ...BASE,
      organisation: {
        devices: { noDownloads: true, noExport: true, watermark: true, pushWithoutContent },
        externalMail: { internalDomains: ['acme.example'] },
        disclaimer: { html: '<p>Acme GmbH</p>', text: 'Acme GmbH' },
      },
    };
    const body = await publicPolicy();
    expect(body.organisation).toEqual({ devices: { pushWithoutContent: pushWithoutContent === true } });
    expect(Object.keys(body).sort()).toEqual(before);
  });

  it('answers for everybody, not with a switch that only a scope turns on: scopes need a sign-in', async () => {
    policy.value = {
      ...BASE,
      scopes: [{ id: 'acme', label: 'Acme', match: { domains: ['example.org'] }, policy: { organisation: { devices: { noInstallPrompt: true, pushWithoutContent: true } } } }],
    };
    expect((await publicPolicy()).organisation).toEqual({ devices: { pushWithoutContent: false } });
  });
});
