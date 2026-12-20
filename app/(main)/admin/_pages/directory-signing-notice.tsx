'use client';

import { useTranslations } from 'next-intl';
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
const ROOT_KEYS = { variable: 'EXTENSION_DIRECTORY_ROOT_KEYS', format: 'mldsa65-ed25519:<key>' };

/** The `t` of admin.signing. */
type Translate = (key: string, values?: Record<string, string | number>) => string;

function sentence(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** The warning for a self-hosted directory that isn't checked with a post-quantum signature. */
function weakDirectoryText(signing: DirectorySigning, t: Translate): string {
  if (signing.scheme === 'none') {
    return signing.requirePostQuantum
      ? `${t('directory_none_required')} ${t('directory_add_key_or_off', ROOT_KEYS)}`
      : `${t('directory_none')} ${t('directory_add_key', ROOT_KEYS)}`;
  }
  return signing.requirePostQuantum
    ? `${t('directory_classic_required')} ${t('directory_add_key_or_off', ROOT_KEYS)}`
    : t('directory_classic', ROOT_KEYS);
}

/**
 * Shown for a self-hosted directory that signs with Ed25519 only or not at
 * all (the cases "Require post-quantum signatures" decides), and for any
 * directory whose signing configuration can't be read. A directory with a
 * post-quantum root is always held to it, and the official one follows the
 * root built into this release.
 */
export function DirectorySigningNotice({ signing, onChanged }: { signing: DirectorySigning | null; onChanged: () => void }) {
  const t = useTranslations('admin.signing');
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
        setMessage({ type: 'error', text: data.error || t('directory_save_failed') });
        return;
      }
      onChanged();
    } catch {
      setMessage({ type: 'error', text: t('directory_save_failed') });
    }
  }

  return (
    <div className="space-y-2" data-testid="directory-signing-notice">
      {brokenKeys && <ConfigNote tone="warning">{t('directory_refused', { reason: brokenKeys })}</ConfigNote>}
      {signing.settingError && <ConfigNote tone="warning">{sentence(signing.settingError)}</ConfigNote>}
      {weak && !brokenKeys && <ConfigNote tone="warning">{weakDirectoryText(signing, t)}</ConfigNote>}
      {weak && (
        <ConfigToggleItem
          label={t('directory_require_pq')}
          description={signing.setting === 'auto' ? t('directory_require_pq_auto') : t('directory_require_pq_description')}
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
