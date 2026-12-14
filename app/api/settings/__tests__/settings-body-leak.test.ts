// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// Settings carry signatures and templates. A body that isn't JSON got a 500
// whose message, and the log line, quoted the parser's error, which quotes
// the body itself.

const SECRET = 'SIGNATURE-SECRET';
const logged = vi.hoisted(() => [] as unknown[][]);
vi.mock('@/lib/logger', () => {
  const record = (...args: unknown[]) => { logged.push(args); };
  return { logger: { warn: record, error: record, debug: record, info: record } };
});
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined, set: vi.fn(), delete: vi.fn(), getAll: () => [], has: () => false }),
}));

vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
  logged.length = 0;
  vi.stubEnv('SESSION_SECRET', 'x'.repeat(64));
  vi.stubEnv('SETTINGS_SYNC_ENABLED', 'true');
});

describe('POST /api/settings with a body that is not JSON', () => {
  it.each([
    ['not JSON', `{"settings":{"signature":${SECRET}}`],
    ['JSON null', 'null'],
  ])('%s: 400, and nothing of the body in the answer or the log', async (_name, body) => {
    const { POST } = await import('@/app/api/settings/route');
    const res = await POST(new NextRequest('https://webmail.example/api/settings', {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
    }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Invalid request body' });
    expect(JSON.stringify(logged)).not.toContain(SECRET);
  });
});
