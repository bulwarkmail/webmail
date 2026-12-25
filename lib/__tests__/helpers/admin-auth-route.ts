import { vi } from 'vitest';

/**
 * What /api/admin/auth loads around the code that decides who is an admin, for `vi.mock`:
 *
 *   vi.mock('@/lib/admin/password', () => passwordModule());
 *
 * Import none of the mocked modules here: the factory would wait for itself.
 */
export const state = {
  config: {} as Record<string, unknown>,
  adminPasswordConfigured: false,
};
export const setAdminSessionCookie = vi.fn();
export const auditLog = vi.fn();

export const nextServer = () => ({
  NextResponse: {
    json: (data: unknown, init?: { status?: number }) => ({ json: async () => data, status: init?.status ?? 200 }),
  },
});

export const configManagerModule = () => ({
  configManager: {
    ensureLoaded: vi.fn().mockResolvedValue(undefined),
    get: (key: string, defaultValue?: unknown) => (key in state.config ? state.config[key] : defaultValue),
  },
});

export const passwordModule = () => ({
  initAdminPassword: vi.fn().mockResolvedValue(true),
  isAdminEnabled: () => state.adminPasswordConfigured,
  verifyAdminPassword: vi.fn(),
  updateLastLogin: vi.fn().mockResolvedValue(undefined),
  getAdminMeta: () => null,
});

/** Nobody has an admin session yet. */
export const sessionModule = () => ({
  setAdminSessionCookie,
  clearAdminSessionCookie: vi.fn(),
  requireAdminAuth: async () => ({ error: 'unauthorized' }),
  getClientIP: () => '127.0.0.1',
  isSameOriginRequest: () => true,
  getAdminDeviceId: async () => null,
  setAdminDeviceCookie: vi.fn(),
});

export const noRateLimit = () => ({
  checkRateLimit: () => ({ allowed: true, retryAfterMs: 0 }),
  checkDeviceRateLimit: () => ({ allowed: true, retryAfterMs: 0 }),
});

/** The fetch of a Stalwart that refuses the superuser probe; `mail` is what it says about the credential. */
export const refusingStalwart = (mail: { status: number; username: string; accountName: string }) =>
  vi.fn(async (url: string, init?: { body?: string }) => {
    if (url.endsWith('/.well-known/jmap')) {
      return {
        ok: mail.status === 200,
        status: mail.status,
        headers: { get: () => null },
        json: async () => ({
          username: mail.username,
          primaryAccounts: { 'urn:ietf:params:jmap:mail': 'm1', 'urn:stalwart:jmap': 'm1' },
          accounts: { m1: { name: mail.accountName } },
        }),
      };
    }
    const [method] = JSON.parse(init?.body ?? '{}').methodCalls[0];
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({
        methodResponses: [['error', { type: 'forbidden', description: `Not allowed: ${method}` }, '0']],
      }),
    };
  });

async function answer(response: unknown) {
  const res = response as { status: number; json: () => Promise<Record<string, unknown>> };
  return { status: res.status, body: await res.json() };
}

/** The route keeps its check cache until the test calls `vi.resetModules()`. */
export async function callGet() {
  const { GET } = await import('@/app/api/admin/auth/route');
  return answer(await GET({} as Parameters<typeof GET>[0]));
}

export async function callPost(body: Record<string, unknown>) {
  const { POST } = await import('@/app/api/admin/auth/route');
  return answer(await POST({ json: async () => body } as Parameters<typeof POST>[0]));
}
