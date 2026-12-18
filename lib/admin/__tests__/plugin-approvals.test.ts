/**
 * @vitest-environment node
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'plugin-approvals-'));
  vi.stubEnv('ADMIN_CONFIG_DIR', dir);
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('plugin approval requests', () => {
  it('keeps requests from several users that arrive at once', async () => {
    const { requestApproval, listApprovals } = await import('../plugin-approvals');
    const users = Array.from({ length: 8 }, (_, i) => `user${i}@example.org`);

    const results = await Promise.allSettled(users.map((user, i) =>
      requestApproval(`plugin-${i}x`, String(i).repeat(64), { name: `P${i}` }, user)));

    expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
    expect(await listApprovals()).toHaveLength(8);
    const onDisk = JSON.parse(readFileSync(path.join(dir, 'plugin-approvals.json'), 'utf-8'));
    expect(onDisk.entries).toHaveLength(8);
  });
});

describe('withdrawing an approval request', () => {
  it("drops only the requester's own pending request, never a decision", async () => {
    const { requestApproval, decideApproval, withdrawApproval, getApprovalStatus } = await import('../plugin-approvals');
    await requestApproval('withdrawn-one', 'a'.repeat(64), { name: 'W' }, 'alice@example.org');
    await requestApproval('decided-one', 'b'.repeat(64), { name: 'D' }, 'alice@example.org');
    await decideApproval('decided-one', 'b'.repeat(64), 'approved', 'admin');

    expect(await withdrawApproval('withdrawn-one', 'a'.repeat(64), 'bob@example.org')).toBe(false);
    expect((await getApprovalStatus('withdrawn-one', 'a'.repeat(64))).status).toBe('pending');
    expect(await withdrawApproval('withdrawn-one', 'a'.repeat(64), 'alice@example.org')).toBe(true);
    expect((await getApprovalStatus('withdrawn-one', 'a'.repeat(64))).status).toBe('not-requested');
    expect(await withdrawApproval('decided-one', 'b'.repeat(64), 'alice@example.org')).toBe(false);
    expect((await getApprovalStatus('decided-one', 'b'.repeat(64))).status).toBe('approved');
  });

  // Two users asking for the same package share one request. The first one's
  // withdrawal used to take the second one's place in the admin's queue too.
  it("keeps the other user's request when one withdraws, whoever asked first", async () => {
    const { requestApproval, withdrawApproval, getApprovalStatus, listApprovals } = await import('../plugin-approvals');
    const first = 'c'.repeat(64);
    await requestApproval('shared-one', first, { name: 'S' }, 'alice@example.org');
    await requestApproval('shared-one', first, { name: 'S' }, 'bob@example.org');
    expect(await withdrawApproval('shared-one', first, 'alice@example.org')).toBe(true);
    expect((await getApprovalStatus('shared-one', first)).status).toBe('pending');
    expect((await listApprovals()).find((e) => e.pluginId === 'shared-one')?.requestedBy).toBe('bob@example.org');
    expect(await withdrawApproval('shared-one', first, 'alice@example.org')).toBe(false);
    expect(await withdrawApproval('shared-one', first, 'bob@example.org')).toBe(true);
    expect((await getApprovalStatus('shared-one', first)).status).toBe('not-requested');

    const second = 'd'.repeat(64);
    await requestApproval('shared-two', second, { name: 'T' }, 'alice@example.org');
    await requestApproval('shared-two', second, { name: 'T' }, 'bob@example.org');
    expect(await withdrawApproval('shared-two', second, 'bob@example.org')).toBe(true);
    expect((await listApprovals()).find((e) => e.pluginId === 'shared-two')).toMatchObject({ status: 'pending', requestedBy: 'alice@example.org' });
    expect((await listApprovals()).find((e) => e.pluginId === 'shared-two')?.alsoRequestedBy).toBeUndefined();
  });
});
