// @vitest-environment node
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { loadUserSettings, updateUserSettings } from '@/lib/settings-sync';
import { MAX_SYNCED_SUBSCRIPTIONS, MAX_SYNCED_TEMPLATES, MAX_SYNCED_TOMBSTONES, SETTINGS_MAX_BYTES } from '@/lib/settings-sync-limits';

// A save is merged into the stored settings: the limits are on what the
// account ends up with, and one that is over them already can still shrink.

vi.mock('@/lib/auth/session-secret', () => ({ getSessionSecret: () => 's'.repeat(64), hasSessionSecret: () => true }));
vi.mock('@/lib/logger', () => ({ logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} } }));
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: async () => {},
    get: (key: string, fallback: unknown) => (key === 'settingsSyncEnabled' ? true : fallback),
    getPolicy: () => ({ restrictions: {} }),
  },
}));
vi.mock('@/lib/stalwart/credential-liveness', async (original) => ({
  ...(await original<typeof import('@/lib/stalwart/credential-liveness')>()),
  storedCredentialLiveness: async () => 'valid',
}));
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => { jar.set(name, value); },
    delete: (name: string) => { jar.delete(name); },
  }),
}));

const SERVER = 'https://mail.example.org';
const USER = 'user@example.org';
const MB = 1024 * 1024;
let dir: string;

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'settings-size-'));
  vi.stubEnv('SETTINGS_DATA_DIR', dir);
  vi.stubEnv('SETTINGS_SYNC_ENABLED', 'true');
  jar.clear();
  const { setStalwartAuthContext } = await import('@/lib/stalwart/auth-context');
  await setStalwartAuthContext(0, { serverUrl: SERVER, username: USER, authHeader: 'Basic x', address: USER });
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const template = (id: string, size = 10, updatedAt = '2026-10-01T00:00:00.000Z') => ({ id, updatedAt, body: 'x'.repeat(size) });
const subscription = (id: string) => ({ id, url: `https://cal.example/${id}.ics`, calendarId: id, name: id, updatedAt: '2026-10-01T00:00:00.000Z' });
const many = <T>(count: number, make: (id: string) => T): T[] => Array.from({ length: count }, (_, i) => make(`id${i}`));

async function save(settings: Record<string, unknown>) {
  const body = JSON.stringify({ username: USER, serverUrl: SERVER, settings });
  const { POST } = await import('@/app/api/settings/route');
  const res = await POST(new NextRequest('https://webmail.example/api/settings', {
    method: 'POST',
    headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) },
    body,
  }));
  return res.status;
}
const file = () => path.join(dir, readdirSync(dir).find((name) => name.endsWith('.enc'))!);
const ids = async (field = 'templates') => ((await loadUserSettings(USER, SERVER))![field] as { id: string }[]).map((entry) => entry.id);

describe('synced settings', () => {
  it('stop at the size limit across saves, and keep what was stored', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push(await save({ theme: `t${i}`, templates: [template(`t${i}`, 0.7 * MB)] }));
    expect(statuses).toEqual([200, 200, 413, 413]);
    expect(await ids()).toEqual(['t0', 't1']);
    expect(statSync(file()).size).toBeLessThanOrEqual(SETTINGS_MAX_BYTES + 100);
    // Still open to a save that fits.
    expect(await save({ theme: 'dark', templates: [template('t0', 0.7 * MB), template('t1', 0.7 * MB)] })).toBe(200);
  });

  it('merge the entries of two browsers that save in turn', async () => {
    expect(await save({ templates: [template('one')], icalSubscriptions: [subscription('one')] })).toBe(200);
    expect(await save({ templates: [template('two')], icalSubscriptions: [subscription('two')] })).toBe(200);
    expect((await ids()).sort()).toEqual(['one', 'two']);
    expect((await ids('icalSubscriptions')).sort()).toEqual(['one', 'two']);
  });

  it('take a limited number of templates and of calendar subscriptions', async () => {
    expect(await save({ templates: many(MAX_SYNCED_TEMPLATES, template), icalSubscriptions: many(MAX_SYNCED_SUBSCRIPTIONS, subscription) })).toBe(200);
    expect(await save({ templates: [template('more')] })).toBe(413);
    expect(await save({ icalSubscriptions: [subscription('more')] })).toBe(413);
    expect(await ids()).toHaveLength(MAX_SYNCED_TEMPLATES);
    // On the first save too.
    rmSync(file());
    expect(await save({ templates: many(MAX_SYNCED_TEMPLATES + 1, template) })).toBe(413);
  });

  it('remember a limited number of deletions, the newest', async () => {
    const start = Date.now() - 60 * 60_000;
    const deleted = Object.fromEntries(many(MAX_SYNCED_TOMBSTONES + 5, (id) => id).map((id, i) => [id, new Date(start + i).toISOString()]));
    for (let i = 0; i < 2; i++) {
      expect(await save({ templates: [], deletedTemplateIds: deleted, icalSubscriptions: [], deletedSubscriptionIds: deleted })).toBe(200);
      const stored = (await loadUserSettings(USER, SERVER))!;
      for (const field of ['deletedTemplateIds', 'deletedSubscriptionIds']) {
        const kept = Object.keys(stored[field] as object);
        expect(kept).toHaveLength(MAX_SYNCED_TOMBSTONES);
        expect(kept).toContain(`id${MAX_SYNCED_TOMBSTONES + 4}`);
        expect(kept).not.toContain('id0');
      }
    }
  });

  it('forget a deletion dated in the future in its time, without losing one from a device whose clock runs fast', async () => {
    const fast = new Date(Date.now() + 10 * 60_000).toISOString();
    expect(await save({ templates: [], deletedTemplateIds: { far: '2999-01-01T00:00:00.000Z', fast } })).toBe(200);
    const deleted = (await loadUserSettings(USER, SERVER))!.deletedTemplateIds as Record<string, string>;
    expect(Date.parse(deleted.far)).toBeLessThanOrEqual(Date.now());
    expect(deleted.fast).toBe(fast);
  });
});

describe('synced settings that are over the limits already', () => {
  const templates = [template('a', 1.5 * MB), template('b', 1.5 * MB), template('c', 1.5 * MB)];

  it('stay as they are when a save would make them bigger', async () => {
    await updateUserSettings(USER, SERVER, () => ({ templates }));
    const before = readFileSync(file());
    expect(await save({ templates: [template('d')] })).toBe(413);
    expect(readFileSync(file()).equals(before)).toBe(true);
    const { GET } = await import('@/app/api/settings/route');
    const res = await GET(new NextRequest('https://webmail.example/api/settings', { headers: { 'x-settings-username': USER, 'x-settings-server': SERVER } }));
    expect((await res.json()).settings.templates).toHaveLength(3);
  });

  it('take a save that only removes something, though it carries all the rest', async () => {
    await updateUserSettings(USER, SERVER, () => ({ templates }));
    expect(await save({ templates: templates.slice(0, 2), deletedTemplateIds: { c: new Date().toISOString() } })).toBe(200);
    expect(await ids()).toEqual(['a', 'b']);
    expect(await save({ templates: [], deletedTemplateIds: { a: new Date().toISOString(), b: new Date().toISOString() } })).toBe(200);
    expect(await ids()).toEqual([]);
  });

  it('may have a setting changed with more templates than the limit', async () => {
    await updateUserSettings(USER, SERVER, () => ({ templates: many(MAX_SYNCED_TEMPLATES + 20, template) }));
    expect(await save({ theme: 'dark', templates: many(MAX_SYNCED_TEMPLATES + 20, template) })).toBe(200);
    expect(await ids()).toHaveLength(MAX_SYNCED_TEMPLATES + 20);
  });

  it('do not let another account send a large save', async () => {
    await updateUserSettings('other@example.org', SERVER, () => ({ templates }));
    expect(await save({ templates })).toBe(413);
  });
});
