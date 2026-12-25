'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { apiFetch } from '@/lib/browser-navigation';
import { withEdit } from '@/lib/admin/edits';
import { useAdminFeedback } from '@/components/admin/feedback';

export interface ConfigEntry {
  // Sensitive keys (sessionSecret, oauthClientSecret) come back with
  // `value` omitted and `hasValue` set instead - the server never echoes
  // the raw secret to the client.
  value?: unknown;
  source: 'admin' | 'env' | 'default';
  hasValue?: boolean;
}

/**
 * The admin config of a settings page: loaded from /api/admin/config, edited
 * locally, saved in one PATCH, a key put back to its default with DELETE.
 * `savedText` is the success line after a save; `revertedText`, when given,
 * the one after a revert.
 */
export function useConfigEditor({ savedText, revertedText }: { savedText: string; revertedText?: (key: string) => string }) {
  const [config, setConfig] = useState<Record<string, ConfigEntry>>({});
  const [edits, setEdits] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const setMessage = useAdminFeedback();
  const t = useTranslations('admin.common');
  const loadFailed = t('load_failed');

  // Only the first load shows the skeleton: swapping the page out after a
  // save would throw away the scroll position.
  const reload = useCallback(async () => {
    try {
      const res = await apiFetch('/api/admin/config');
      if (!res.ok) throw new Error();
      setConfig(await res.json());
    } catch {
      setMessage({ type: 'error', text: loadFailed });
    }
    setLoading(false);
  }, [setMessage, loadFailed]);

  useEffect(() => {
    void reload();
    // Once, when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleChange(key: string, value: unknown) {
    setEdits((prev) => withEdit(prev, key, value, config[key]?.value));
    setMessage(null);
  }

  function currentValue(key: string): unknown {
    if (key in edits) return edits[key];
    return config[key]?.value;
  }

  async function handleSave() {
    if (Object.keys(edits).length === 0) return;
    setSaving(true);
    setMessage(null);

    // Save always ends, also when the request itself fails (offline, a reset
    // connection) or the error page isn't JSON (a proxy's).
    try {
      const res = await apiFetch('/api/admin/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(edits),
      });

      if (res.ok) {
        setMessage({ type: 'success', text: savedText });
        setEdits({});
        await reload();
      } else {
        const data = await res.json().catch(() => ({}));
        setMessage({ type: 'error', text: data.error || t('save_failed') });
      }
    } catch {
      setMessage({ type: 'error', text: t('save_failed') });
    } finally {
      setSaving(false);
    }
  }

  async function handleRevert(key: string) {
    let res: Response;
    try {
      res = await apiFetch('/api/admin/config', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key }),
      });
    } catch {
      setMessage({ type: 'error', text: t('save_failed') });
      return;
    }
    if (res.ok) {
      setEdits((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      await reload();
      if (revertedText) setMessage({ type: 'success', text: revertedText(key) });
    } else {
      const data = await res.json().catch(() => ({}));
      setMessage({ type: 'error', text: data.error || t('save_failed') });
    }
  }

  return {
    config,
    edits,
    setEdits,
    loading,
    saving,
    hasEdits: Object.keys(edits).length > 0,
    reload,
    handleChange,
    currentValue,
    handleSave,
    handleRevert,
  };
}
