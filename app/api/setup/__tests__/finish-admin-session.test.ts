/**
 * @vitest-environment node
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Finishing the wizard signs the admin in with the password it just set, so
// the dashboard opens without typing it again. Only that one finish: a failed
// or repeated one opens no session. Real token, config, password and session
// modules on a scratch directory.

const { jar, written } = vi.hoisted(() => ({ jar: new Map<string, string>(), written: new Map<string, Record<string, unknown> | undefined>() }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
    set: (name: string, value: string, options?: Record<string, unknown>) => { jar.set(name, value); written.set(name, options); },
    delete: (name: string) => { jar.delete(name); },
  }),
}));

let dir: string;
let route: typeof import('../finish/route');
let token: string;

function finish(body: unknown, forwardedFor = '203.0.113.7'): Promise<Response> {
  return route.POST(new NextRequest('http://localhost:3000/api/setup/finish', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': forwardedFor },
    body: JSON.stringify(body),
  }));
}

function audit(): string {
  try {
    return readFileSync(path.join(dir, 'audit.log'), 'utf8');
  } catch {
    return '';
  }
}

async function adminSession(): Promise<unknown> {
  const value = jar.get('admin_session');
  if (!value) return null;
  const { verifyCurrentAdminSession } = await import('@/lib/admin/session');
  return verifyCurrentAdminSession(value);
}

describe('POST /api/setup/finish signs the admin in', () => {
  beforeEach(async () => {
    vi.resetModules();
    delete (globalThis as Record<symbol, unknown>)[Symbol.for('bulwark.admin.configManager')];
    dir = mkdtempSync(path.join(tmpdir(), 'bw-setup-finish-'));
    vi.stubEnv('ADMIN_STATE_DIR', dir);
    vi.stubEnv('ADMIN_CONFIG_DIR', dir);
    vi.stubEnv('SESSION_SECRET', 'x'.repeat(64));
    vi.stubEnv('JMAP_SERVER_URL', '');
    vi.stubEnv('DEMO_MODE', '');
    vi.stubEnv('ADMIN_PASSWORD', '');
    jar.clear();
    const { configManager } = await import('@/lib/admin/config-manager');
    await configManager.ensureLoaded();
    await configManager.setAdminConfig({ jmapServerUrl: 'https://mail.example.com' });
    const { ensureSetupToken } = await import('@/lib/setup/token');
    token = await ensureSetupToken();
    const { SETUP_COOKIE } = await import('@/lib/setup/session');
    jar.set(SETUP_COOKIE, token);
    route = await import('../finish/route');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    delete (globalThis as Record<symbol, unknown>)[Symbol.for('bulwark.admin.configManager')];
    rmSync(dir, { recursive: true, force: true });
  });

  it('sets the admin session on a successful finish', async () => {
    const res = await finish({ adminPassword: 'correct horse battery' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, signedIn: true });
    expect(await adminSession()).toMatchObject({ role: 'admin' });
    expect(jar.get('admin_device')).toBeTruthy();
    expect(jar.get('bulwark_setup_token')).toBe('');
    expect(written.get('bulwark_setup_token')).toMatchObject({ httpOnly: true, sameSite: 'lax', secure: false, path: '/', maxAge: 0 });
    const log = audit();
    expect(log).toContain('setup.finish');
    expect(log).toMatch(/admin\.login.*setup/);
    // The session opened with the password the wizard set.
    const { verifyAdminPassword } = await import('@/lib/admin/password');
    expect(await verifyAdminPassword('correct horse battery')).toBe(true);
  });

  it('logs the client\'s address, as the sign-in line does', async () => {
    await finish({ adminPassword: 'correct horse battery' }, '10.0.0.1, 203.0.113.7');
    const lines = audit().trim().split('\n').map((line) => JSON.parse(line) as { action: string; ip: string });
    expect(lines.map(({ action, ip }) => [action, ip])).toEqual([['setup.finish', '203.0.113.7'], ['admin.login', '203.0.113.7']]);
  });

  it('turns off what the mail proxy does not have, and only with it', async () => {
    vi.stubEnv('LEGACY_PROXY_URL', 'http://legacy-proxy:8080');
    const { configManager } = await import('@/lib/admin/config-manager');
    const saved = () => [configManager.get('stalwartFeaturesEnabled', true), configManager.get('oauthEnabled', true)];
    await configManager.setAdminConfig({ jmapInternalServerUrl: 'http://stalwart:8080', stalwartFeaturesEnabled: true, oauthEnabled: true });
    expect((await finish({ adminPassword: 'correct horse battery' })).status).toBe(200);
    expect(saved()).toEqual([true, true]);
    await configManager.setAdminConfig({ jmapInternalServerUrl: 'http://legacy-proxy:8080', setupComplete: false });
    const { ensureSetupToken } = await import('@/lib/setup/token');
    const { SETUP_COOKIE } = await import('@/lib/setup/session');
    jar.set(SETUP_COOKIE, await ensureSetupToken());
    expect((await finish({ adminPassword: 'correct horse battery' })).status).toBe(200);
    expect(saved()).toEqual([false, false]);
  });

  it('opens no session when the password is refused', async () => {
    const res = await finish({ adminPassword: 'short' });
    expect(res.status).toBe(400);
    expect(jar.has('admin_session')).toBe(false);
    expect(audit()).not.toContain('admin.login');
  });

  it('opens no session without a valid setup token', async () => {
    const { SETUP_COOKIE } = await import('@/lib/setup/session');
    jar.set(SETUP_COOKIE, 'not-the-token');
    const res = await finish({ adminPassword: 'correct horse battery' });
    expect(res.status).toBe(401);
    expect(jar.has('admin_session')).toBe(false);
  });

  it('opens no session on a repeated finish', async () => {
    expect((await finish({ adminPassword: 'correct horse battery' })).status).toBe(200);
    jar.clear();
    const { SETUP_COOKIE } = await import('@/lib/setup/session');
    jar.set(SETUP_COOKIE, token);
    const res = await finish({ adminPassword: 'another password' });
    expect(res.status).toBe(404);
    expect(jar.has('admin_session')).toBe(false);
    expect(jar.has('admin_device')).toBe(false);
  });
});
