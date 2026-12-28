// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  secret: true,
  context: false,
  server: 'https://mail.example',
  configured: 'https://mail.example',
  liveness: 'valid',
  jar: new Map<string, string>(),
}));

vi.mock('@/lib/auth/session-secret', () => ({ hasSessionSecret: () => state.secret }));
vi.mock('@/lib/stalwart/credentials', () => ({
  stalwartCredentialsOfSlot: async (_jar: unknown, slot: number) => (state.context && slot === 0 ? { serverUrl: state.server, authHeader: 'Basic x' } : null),
  slotLoginLiveness: async () => state.liveness,
}));
vi.mock('@/lib/stalwart/upstream', () => ({ configuredJmapServerUrl: () => state.configured, configuredJmapServers: () => [] }));
vi.mock('@/lib/stalwart/server-fetch', () => ({ isTrustedJmapServerUrl: async (url: string) => url === state.configured }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (state.jar.has(name) ? { value: state.jar.get(name) } : undefined) }),
}));
vi.mock('@/lib/auth/crypto', () => ({ sessionAuthHeader: () => 'Basic x', decryptSession: (token: string) => (token === 'valid' ? { serverUrl: 'https://mail.example', username: 'user@mail.example' } : null) }));
vi.mock('@/lib/admin/session', () => ({ verifyCurrentAdminSession: async (token: string) => (token === 'admin' ? {} : null) }));
// No maximum session length here (lib/__tests__/session-max-age-identity-routes.test.ts has one).
vi.mock('@/lib/stalwart/auth-context', () => ({
  readCurrentStalwartAuthContext: async () => null,
  rememberedSessionPastMaxAge: async () => false,
}));

import { canSeeInstanceDetails } from '@/lib/auth/instance-details';

const request = new NextRequest('https://mail.example/api/plugins');

beforeEach(() => {
  state.secret = true;
  state.context = false;
  state.server = 'https://mail.example';
  state.configured = 'https://mail.example';
  state.liveness = 'valid';
  state.jar.clear();
});

describe('canSeeInstanceDetails', () => {
  it('refuses a visitor without a session', async () => {
    expect(await canSeeInstanceDetails(request)).toBe(false);
    state.jar.set('jmap_session', 'forged');
    state.jar.set('admin_session', 'forged');
    expect(await canSeeInstanceDetails(request)).toBe(false);
  });

  it('accepts a mailbox session, a remembered session cookie or the admin', async () => {
    state.context = true;
    expect(await canSeeInstanceDetails(request)).toBe(true);

    state.context = false;
    state.jar.set('jmap_session_2', 'valid');
    expect(await canSeeInstanceDetails(request)).toBe(true);

    state.jar.clear();
    state.jar.set('admin_session', 'admin');
    expect(await canSeeInstanceDetails(request)).toBe(true);
  });

  it('refuses a remembered session the mail server no longer takes, and keeps one it cannot be asked about', async () => {
    state.jar.set('jmap_session', 'valid');
    state.liveness = 'refused';
    expect(await canSeeInstanceDetails(request)).toBe(false);
    state.liveness = 'unreachable';
    expect(await canSeeInstanceDetails(request)).toBe(true);
  });

  it('counts a login at a typed server only where no server is configured', async () => {
    state.context = true;
    state.server = 'https://outsider.example';
    expect(await canSeeInstanceDetails(request)).toBe(false);
    state.configured = '';
    expect(await canSeeInstanceDetails(request)).toBe(true);
  });

  it('keeps answering everyone where no session secret exists to tell sessions apart', async () => {
    state.secret = false;
    expect(await canSeeInstanceDetails(request)).toBe(true);
  });
});
