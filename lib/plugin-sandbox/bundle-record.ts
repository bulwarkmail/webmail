// Records the host keeps about a plugin for the next page load. Each is for
// one bundle of the plugin: what another bundle did says nothing about this one.

import type { InstalledPlugin } from '../plugin-types';
import { normalHash } from './bundle-integrity';

export type PluginKey = Pick<InstalledPlugin, 'id' | 'version' | 'bundleHash'>;
type BundleId = { hash: string } | { version: string };

/** Which bundle a record is for: its hash, or its version for a plugin without one. */
export function bundleOf(plugin: Omit<PluginKey, 'id'>): BundleId {
  const hash = normalHash(plugin.bundleHash);
  return hash ? { hash } : { version: plugin.version };
}

/** What `check` makes of the record `read` finds; null when there is none, it is for another bundle or it is broken. */
export function readBundleRecord<T>(read: () => string | null, bundle: BundleId, check: (record: Record<string, unknown>) => T | null): T | null {
  try {
    const raw = read();
    if (!raw) return null;
    const record = JSON.parse(raw) as Record<string, unknown>;
    const same = 'hash' in bundle ? record.hash === bundle.hash : record.version === bundle.version;
    return same ? check(record) : null;
  } catch {
    return null;
  }
}
