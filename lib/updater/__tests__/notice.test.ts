// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { UpdateStatus } from '@/lib/version-check/types';
import { agentWillInstall } from '../notice';

// With the host's update agent installing releases by itself, the update
// notice stays away for normal releases and shows for everything else.

let dir: string;
const update = (severity: UpdateStatus['severity']): UpdateStatus => ({
  schema: 1, current: '1.24.0', latest: '1.24.1', updateAvailable: true, severity,
  url: null, advisory: null, checkedAt: '2026-12-21T10:00:00Z',
});

function agent(overrides: Record<string, unknown> = {}, settings: Record<string, unknown> = {}) {
  writeFileSync(path.join(dir, 'out', 'heartbeat.json'), JSON.stringify({ schema: 1, at: new Date().toISOString(), agentVersion: '1.0.0' }));
  writeFileSync(path.join(dir, 'out', 'status.json'), JSON.stringify({
    schema: 1, agentVersion: '1.0.0', state: 'idle',
    settings: { channel: 'stable', window: { start: '02:00', end: '05:00' }, timezone: 'local', securityImmediately: true, osUpdates: false, osReboot: false, ...settings },
    settingsSeq: 0, settingsError: null, requestSeq: 0, requestError: null,
    current: { version: '1.24.0', digest: null, since: null }, previous: null,
    available: { version: '1.24.1', severity: 'normal', advisory: null, releasedAt: null, autoInstallAt: '2026-12-22T02:00:00Z', held: false },
    nextRun: null, rebootPending: false, last: null, skipped: [], backups: [],
    ...overrides,
  }));
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'bulwark-notice-'));
  mkdirSync(path.join(dir, 'out'), { recursive: true });
  vi.stubEnv('BULWARK_UPDATER_DIR', dir);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('update notice with the update agent', () => {
  it('stays away for a normal release the agent installs', async () => {
    agent();
    expect(await agentWillInstall(update('normal'))).toBe(true);
  });

  it('shows security notices, and everything without an agent', async () => {
    agent();
    expect(await agentWillInstall(update('security'))).toBe(false);
    expect(await agentWillInstall(update('deprecated'))).toBe(false);
    vi.stubEnv('BULWARK_UPDATER_DIR', '');
    expect(await agentWillInstall(update('normal'))).toBe(false);
  });

  it('shows the notice when the agent is off, holds the release back or skipped it', async () => {
    agent({}, { channel: 'off' });
    expect(await agentWillInstall(update('normal'))).toBe(false);
    agent({ available: { version: '1.24.1', severity: 'normal', advisory: null, releasedAt: null, autoInstallAt: null, held: true } });
    expect(await agentWillInstall(update('normal'))).toBe(false);
    agent({ skipped: ['1.24.1'] });
    expect(await agentWillInstall(update('normal'))).toBe(false);
  });
});
