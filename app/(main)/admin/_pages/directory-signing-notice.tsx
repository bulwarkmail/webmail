'use client';

import { apiFetch } from '@/lib/browser-navigation';
import { useAdminFeedback } from '@/components/admin/feedback';
import { ConfigNote, ConfigToggleItem } from '@/components/admin/config-items';

/** What GET /api/admin/marketplace says about how its directory signs (lib/admin/directory-keys.ts). */
export interface DirectorySigning {
  scheme: 'hybrid' | 'ed25519' | 'none';
  official: boolean;
  /** "Require post-quantum signatures" as it applies now. */
  requirePostQuantum: boolean;
  setting: 'auto' | 'on' | 'off';
  settingSource: 'admin' | 'env' | 'default';
}

const KEY = 'extensionDirectoryRequirePostQuantum';

/**
 * Shown only for a self-hosted directory whose root keys are all Ed25519: the
 * one case "Require post-quantum signatures" decides. A directory with a
 * post-quantum root is always held to it, and the official one follows the
 * root built into this release.
 */
export function DirectorySigningNotice({ signing, onChanged }: { signing: DirectorySigning | null; onChanged: () => void }) {
  const setMessage = useAdminFeedback();
  if (!signing || signing.official || signing.scheme !== 'ed25519') return null;

  async function save(init: RequestInit) {
    try {
      const res = await apiFetch('/api/admin/config', { ...init, headers: { 'Content-Type': 'application/json' } });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setMessage({ type: 'error', text: data.error || 'Failed to save' });
        return;
      }
      onChanged();
    } catch {
      setMessage({ type: 'error', text: 'Failed to save' });
    }
  }

  return (
    <div className="space-y-2" data-testid="directory-signing-notice">
      <ConfigNote tone="warning">
        {signing.requirePostQuantum
          ? 'This directory signs with Ed25519 only, so nothing from it installs while post-quantum signatures are required. Add its post-quantum root key to EXTENSION_DIRECTORY_ROOT_KEYS as mldsa65-ed25519:<key>, or turn this off.'
          : 'This directory signs with Ed25519 only, which a quantum computer could forge. Once its operator publishes a post-quantum root key, add it to EXTENSION_DIRECTORY_ROOT_KEYS as mldsa65-ed25519:<key>.'}
      </ConfigNote>
      <ConfigToggleItem
        label="Require post-quantum signatures"
        description={signing.setting === 'auto'
          ? 'Refuses extensions from a directory that signs with Ed25519 only. Turns on by itself on 1 January 2030.'
          : 'Refuses extensions from a directory that signs with Ed25519 only.'}
        configKey={KEY}
        value={signing.requirePostQuantum}
        source={signing.settingSource}
        onChange={(key, checked) => void save({ method: 'PATCH', body: JSON.stringify({ [key]: checked ? 'on' : 'off' }) })}
        onRevert={(key) => void save({ method: 'DELETE', body: JSON.stringify({ key }) })}
      />
    </div>
  );
}
