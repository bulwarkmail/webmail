/**
 * @vitest-environment node
 *
 * Before the setup wizard ran, proxy.ts answers every API but the wizard's
 * with 503. /api/version stays open: the host agent checks a switch by the
 * build id it answers, and a fresh install switches before anyone opens the
 * wizard.
 */
import { describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: vi.fn(async () => {}),
    get: vi.fn((_key: string, fallback: unknown) => fallback),
    getPolicy: vi.fn(() => ({ features: {} })),
  },
}));
vi.mock('@/lib/setup/state', () => ({ detectSetupState: vi.fn(() => 'bootstrap') }));
vi.mock('@/lib/admin/csp-frame-origins', () => ({ getEnabledPluginFrameOrigins: vi.fn(async () => []) }));
// next-intl's ESM build doesn't load under vitest's node resolver.
vi.mock('next-intl/middleware', async () => {
  const { NextResponse } = await import('next/server');
  return { default: () => () => NextResponse.next() };
});

import { proxy } from '@/proxy';

describe('proxy: setup wizard not finished yet', () => {
  it('lets /api/version through for the host agent', async () => {
    const response = await proxy(new NextRequest('http://127.0.0.1:3000/api/version'));
    expect(response.status).toBe(200);
    expect(response.headers.get('x-middleware-next')).toBe('1');
  });

  it('still blocks the other APIs', async () => {
    const response = await proxy(new NextRequest('http://127.0.0.1:3000/api/settings'));
    expect(response.status).toBe(503);
  });
});
