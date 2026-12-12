import { adminConfigDocs } from './admin-store';
import { completePolicy, DEFAULT_POLICY_VERSION } from './config-manager';
import { assertWritable } from './paths';
import type { SettingsPolicy } from './types';

const FILE = 'policy-history.json';
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_VERSIONS = 20;

interface Snapshot {
  version: string;
  captured: string;
  policy: SettingsPolicy;
}

function parse(data: Buffer | undefined | null): Snapshot[] {
  if (!data) return [];
  const rows = JSON.parse(data.toString('utf8'));
  if (!Array.isArray(rows)) throw new Error('Invalid policy history');
  return rows;
}

export async function policyHistory(): Promise<Snapshot[]> {
  return parse((await adminConfigDocs().get(FILE))?.data);
}

export class SnapshotTooLarge extends Error {}

/**
 * Checkpoint the last durable version before a dashboard save. A failed
 * save may leave a checkpoint of the current policy, never of the draft.
 * Pass the returned version to setPolicy to refuse intervening edits.
 */
export async function checkpointPolicy(expected?: string): Promise<string | null> {
  assertWritable('save policy history');
  const docs = adminConfigDocs();
  const current = await docs.get('policy.json');
  const version = current?.version ?? DEFAULT_POLICY_VERSION;
  if (expected !== undefined && expected !== version) return null;
  const policy = completePolicy(current ? JSON.parse(current.data.toString('utf8')) : {});
  const snapshot = { version, captured: new Date().toISOString(), policy };
  const bytes = Buffer.byteLength(JSON.stringify(snapshot)) + 2;
  if (bytes > MAX_BYTES) throw new SnapshotTooLarge();
  await docs.update(FILE, data => {
    const previous = parse(data);
    if (previous[0]?.version === version) return undefined;
    const rows = [snapshot];
    let size = bytes;
    for (const row of previous) {
      if (row.version === version) continue;
      size += Buffer.byteLength(JSON.stringify(row)) + 1;
      if (size > MAX_BYTES || rows.length >= MAX_VERSIONS) break;
      rows.push(row);
    }
    return JSON.stringify(rows);
  });
  return version;
}
