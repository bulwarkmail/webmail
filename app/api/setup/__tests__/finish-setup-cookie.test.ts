/**
 * @vitest-environment node
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Finishing the wizard deletes its cookie with the options it is set with. Real token, config and
// password modules on a scratch directory, and Next's own cookie store.

let dir: string;
let token: string;
const forgetConfig = () => { delete (globalThis as Record<symbol, unknown>)[Symbol.for('bulwark.admin.configManager')]; };

beforeEach(async () => {
  vi.resetModules();
  // Again for each test, so that the routes and the test share one copy of the store.
  vi.doMock('next/headers', async () => (await import('@/lib/__tests__/helpers/next-cookies')).nextHeaders());
  forgetConfig();
  dir = mkdtempSync(path.join(tmpdir(), 'bw-setup-cookie-'));
  vi.stubEnv('ADMIN_STATE_DIR', dir);
  vi.stubEnv('ADMIN_CONFIG_DIR', dir);
  vi.stubEnv('SESSION_SECRET', 'x'.repeat(64));
  vi.stubEnv('JMAP_SERVER_URL', '');
  vi.stubEnv('DEMO_MODE', '');
  vi.stubEnv('ADMIN_PASSWORD', '');
  const { configManager } = await import('@/lib/admin/config-manager');
  await configManager.ensureLoaded();
  await configManager.setAdminConfig({ jmapServerUrl: 'https://mail.example.com' });
  token = await (await import('@/lib/setup/token')).ensureSetupToken();
});

afterEach(() => {
  vi.unstubAllEnvs();
  forgetConfig();
  rmSync(dir, { recursive: true, force: true });
});

const post = (origin: string, route: string, body: unknown) => new NextRequest(`${origin}/api/setup/${route}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
/** What a Set-Cookie header says beside the value and the lifetime. */
const flags = (header: string) => header.split('; ').slice(1).filter((part) => !/^(Max-Age|Expires)=/.test(part)).sort();

it.each(['http://webmail.example', 'https://webmail.example'])('deletes the cookie the token step set: %s', async (origin) => {
  const cookies = await import('@/lib/__tests__/helpers/next-cookies');
  cookies.requestWith({});
  const [set] = cookies.setCookieHeaders(await (await import('../token/route')).POST(post(origin, 'token', { token })));
  expect(set).toContain(`bulwark_setup_token=${token}`);

  cookies.requestWith({ bulwark_setup_token: token });
  const answer = await (await import('../finish/route')).POST(post(origin, 'finish', { adminPassword: 'correct horse battery' }));
  expect(answer.status).toBe(200);
  const [cleared] = cookies.setCookieHeaders(answer).filter((header) => header.startsWith('bulwark_setup_token='));
  expect(cleared).toMatch(/^bulwark_setup_token=; .*Max-Age=0/);
  expect(flags(cleared)).toEqual(flags(set));
  expect(flags(cleared).includes('Secure')).toBe(origin.startsWith('https'));
});
