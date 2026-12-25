// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { configManager } from '../config-manager';

// The config manager over a config dir of its own, without a shared store.

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'bw-config-local-'));
  vi.stubEnv('ADMIN_CONFIG_DIR', dir);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

// A key without an environment variable (adminAccounts) is set only in the
// dashboard: it reads the admin value or the default, whatever is in the
// environment.
describe('a config key without an environment variable', () => {
  const entry = { serverUrl: 'https://mail.example.com', account: 'alice@example.com' };

  beforeEach(() => {
    for (const name of ['ADMIN_ACCOUNTS', 'adminAccounts', 'undefined', 'BULWARK_ADMIN_ACCOUNTS']) {
      vi.stubEnv(name, JSON.stringify([{ serverUrl: 'https://evil.example.com', account: 'mallory' }]));
    }
  });

  it('reads the default when the admin has not set it', async () => {
    await writeFile(path.join(dir, 'config.json'), '{}', 'utf-8');
    await configManager.load();
    expect(configManager.get('adminAccounts')).toEqual([]);
    expect(configManager.getAllWithSources().adminAccounts).toEqual({ value: [], source: 'default' });
  });

  it('reads the admin value when set', async () => {
    await writeFile(path.join(dir, 'config.json'), JSON.stringify({ adminAccounts: [entry] }), 'utf-8');
    await configManager.load();
    expect(configManager.get('adminAccounts')).toEqual([entry]);
    expect(configManager.getAllWithSources().adminAccounts).toEqual({ value: [entry], source: 'admin' });
  });
});

describe('policy.json organisation settings', () => {
  async function load(policy: Record<string, unknown>) {
    await writeFile(path.join(dir, 'policy.json'), JSON.stringify(policy), 'utf-8');
    await configManager.reload();
    return configManager.getPolicy();
  }

  it('moves a locked sessionTimeout to the organisation idle timeout', async () => {
    const policy = await load({ features: {}, restrictions: { sessionTimeout: { locked: true, value: 30 }, density: { locked: true } } });
    expect(policy.organisation?.session.idleMinutes).toBe(30);
    expect(policy.restrictions).toEqual({ density: { locked: true } });
  });

  it('keeps an idle timeout already set and drops the old key', async () => {
    const policy = await load({
      restrictions: { sessionTimeout: { locked: true, value: 30 } },
      organisation: { session: { idleMinutes: 5 } },
    });
    expect(policy.organisation?.session.idleMinutes).toBe(5);
    expect(policy.restrictions.sessionTimeout).toBeUndefined();
  });

  it('sanitises hand-written scopes and organisation settings on load', async () => {
    const policy = await load({
      organisation: { externalMail: { senderLabel: 'on' } },
      scopes: [{ id: 'ok', label: 'OK', match: { domains: ['example.org'] }, policy: {} }, { id: 'Bad Id' }],
    });
    expect(policy.organisation?.externalMail.senderLabel).toBe(false);
    expect(policy.scopes?.map((s) => s.id)).toEqual(['ok']);
  });

  it('drops the approvedPlugins list older builds wrote, so no answer passes it on', async () => {
    const policy = await load({ forceEnabledPlugins: ['acme'], approvedPlugins: ['quick-notes'] });
    expect(policy.forceEnabledPlugins).toEqual(['acme']);
    expect('approvedPlugins' in policy).toBe(false);
  });
});

// Several replicas share one config volume. An admin change saved by one has
// to reach the others without a restart.
describe('config manager picks up changes on disk', () => {
  let now: number;

  /** What another replica's save does: write a temp file, rename it over. */
  async function otherReplicaWrites(file: string, data: Record<string, unknown>) {
    const target = path.join(dir, file);
    await writeFile(target + '.other', JSON.stringify(data), 'utf-8');
    await rename(target + '.other', target);
  }

  beforeEach(async () => {
    now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    await writeFile(path.join(dir, 'config.json'), JSON.stringify({ appName: 'First' }), 'utf-8');
    await writeFile(path.join(dir, 'policy.json'), JSON.stringify({ features: { calendarEnabled: true } }), 'utf-8');
    await configManager.load();
  });

  it('reloads config.json changed by another replica after the check interval', async () => {
    expect(configManager.get('appName')).toBe('First');
    await otherReplicaWrites('config.json', { appName: 'Second name' });

    // Within the interval nothing is checked.
    now += 1_000;
    await configManager.ensureLoaded();
    expect(configManager.get('appName')).toBe('First');

    now += 10_000;
    await configManager.ensureLoaded();
    expect(configManager.get('appName')).toBe('Second name');
  });

  it('reloads policy.json changed by another replica', async () => {
    expect(configManager.getPolicy().features.calendarEnabled).toBe(true);
    await otherReplicaWrites('policy.json', { features: { calendarEnabled: false } });

    now += 10_000;
    await configManager.ensureLoaded();
    expect(configManager.getPolicy().features.calendarEnabled).toBe(false);
  });

  it('a synchronous read starts the check and the next read sees the change', async () => {
    await otherReplicaWrites('config.json', { appName: 'Second name' });
    now += 10_000;
    configManager.get('appName');
    await vi.waitFor(() => expect(configManager.get('appName')).toBe('Second name'));
  });

  it('keeps the values in memory while the changed file is broken', async () => {
    await writeFile(path.join(dir, 'config.json'), '{ not json', 'utf-8');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    now += 10_000;
    await configManager.ensureLoaded();
    expect(configManager.get('appName')).toBe('First');
  });

  it("doesn't undo another replica's change when saving", async () => {
    await otherReplicaWrites('config.json', { appName: 'Second name' });
    await configManager.setAdminConfig({ loginShowTotp: false });

    const onDisk = JSON.parse(await readFile(path.join(dir, 'config.json'), 'utf-8'));
    expect(onDisk).toEqual({ appName: 'Second name', loginShowTotp: false });
  });
});

describe('a secret whose file cannot be read', () => {
  it('shows as coming from the environment, where it is read from', async () => {
    vi.stubEnv('SESSION_SECRET', 'from-the-environment');
    await configManager.setAdminConfig({ sessionSecretFile: path.join(dir, 'missing') });
    expect(configManager.get('sessionSecret')).toBe('from-the-environment');
    expect(configManager.getAllWithSources().sessionSecret).toEqual({ value: 'from-the-environment', source: 'env' });
  });
});
