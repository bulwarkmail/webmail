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
  /** EXTENSION_DIRECTORY_REQUIRE_POST_QUANTUM is none of auto, on or off. */
  settingError?: string | null;
  /** Why nothing from this directory installs, when that is so. */
  refusal?: string | null;
}

const KEY = 'extensionDirectoryRequirePostQuantum';
const ADD_ROOT_KEY = 'Add its post-quantum root key to EXTENSION_DIRECTORY_ROOT_KEYS as mldsa65-ed25519:<key>';

function sentence(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** The warning for a self-hosted directory that isn't checked with a post-quantum signature. */
function weakDirectoryText(signing: DirectorySigning): string {
  if (signing.scheme === 'none') {
    return signing.requirePostQuantum
      ? `Nothing from this directory installs: post-quantum signatures are required, and it has no root key. ${ADD_ROOT_KEY}, or turn this off.`
      : `Nothing from this directory is checked: it has no root key, so extensions install unsigned. ${ADD_ROOT_KEY}.`;
  }
  return signing.requirePostQuantum
    ? `This directory signs with Ed25519 only, so nothing from it installs while post-quantum signatures are required. ${ADD_ROOT_KEY}, or turn this off.`
    : 'This directory signs with Ed25519 only, which a quantum computer could forge. Once its operator publishes a post-quantum root key, add it to EXTENSION_DIRECTORY_ROOT_KEYS as mldsa65-ed25519:<key>.';
}

/**
 * Shown for a self-hosted directory that signs with Ed25519 only or not at
 * all (the cases "Require post-quantum signatures" decides), and for any
 * directory whose signing configuration can't be read. A directory with a
 * post-quantum root is always held to it, and the official one follows the
 * root built into this release.
 */
export function DirectorySigningNotice({ signing, onChanged }: { signing: DirectorySigning | null; onChanged: () => void }) {
  const setMessage = useAdminFeedback();
  if (!signing) return null;
  const weak = !signing.official && signing.scheme !== 'hybrid';
  // A refusal the weak-directory text doesn't already explain: the root keys can't be read.
  const brokenKeys = signing.refusal && !(weak && signing.requirePostQuantum) ? signing.refusal : null;
  if (!weak && !brokenKeys && !signing.settingError) return null;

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
      {brokenKeys && <ConfigNote tone="warning">{`Nothing from this directory installs: ${brokenKeys}.`}</ConfigNote>}
      {signing.settingError && <ConfigNote tone="warning">{sentence(signing.settingError)}</ConfigNote>}
      {weak && !brokenKeys && <ConfigNote tone="warning">{weakDirectoryText(signing)}</ConfigNote>}
      {weak && (
        <ConfigToggleItem
          label="Require post-quantum signatures"
          description={signing.setting === 'auto'
            ? 'Refuses extensions from a directory that signs with Ed25519 only or not at all. Turns on by itself on 1 January 2030.'
            : 'Refuses extensions from a directory that signs with Ed25519 only or not at all.'}
          configKey={KEY}
          value={signing.requirePostQuantum}
          source={signing.settingSource}
          onChange={(key, checked) => void save({ method: 'PATCH', body: JSON.stringify({ [key]: checked ? 'on' : 'off' }) })}
          onRevert={(key) => void save({ method: 'DELETE', body: JSON.stringify({ key }) })}
        />
      )}
    </div>
  );
}
