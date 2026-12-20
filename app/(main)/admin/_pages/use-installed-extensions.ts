'use client';

import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import { apiFetch } from '@/lib/browser-navigation';
import { useAdminFeedback } from '@/components/admin/feedback';
import type { ExtensionEntry } from './extension-detail';

interface ExtensionListText {
  /** Shown when the list can't be loaded. */
  loadError: string;
  /** Returned when the server refuses to turn one on or off. */
  changeError: string;
}

/**
 * The plugins or themes installed on this Bulwark, with the on/off switches
 * the page changed but hasn't saved yet.
 */
export function useInstalledExtensions(kind: 'plugins' | 'themes', text: ExtensionListText) {
  const tExtension = useTranslations('admin.extension');
  const endpoint = `/api/admin/${kind}`;
  const [entries, setEntries] = useState<ExtensionEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  // On/off per entry waits for Save, like the policy switches on the page.
  const [enabledDraft, setEnabledDraft] = useState<Record<string, boolean>>({});
  const setMessage = useAdminFeedback();

  const reload = useCallback(async () => {
    try {
      const res = await apiFetch(endpoint);
      if (!res.ok) throw new Error();
      setEntries(await res.json());
    } catch {
      setLoadFailed(true);
      setMessage({ type: 'error', text: text.loadError });
    } finally {
      setLoading(false);
    }
    // The endpoint and texts are fixed per page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setMessage]);

  const isOn = (entry: ExtensionEntry) => enabledDraft[entry.id] ?? entry.enabled;
  const switched = entries.filter((entry) => isOn(entry) !== entry.enabled);

  /** Turns one entry on or off on the server; returns the error text, or null. */
  async function setEnabled(id: string, enabled: boolean): Promise<string | null> {
    let res: Response;
    try {
      res = await apiFetch(endpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, enabled }),
      });
    } catch {
      // No connection: the save goes on with the rest and reports this one.
      return text.changeError;
    }
    if (res.ok) {
      setEntries((prev) => prev.map((entry) => (entry.id === id ? { ...entry, enabled } : entry)));
      return null;
    }
    const data = await res.json().catch(() => ({}));
    return data.error || text.changeError;
  }

  /** Sends every switch changed here; returns the errors, each with the entry's name. */
  async function saveSwitches(): Promise<string[]> {
    const errors: string[] = [];
    for (const entry of switched) {
      const error = await setEnabled(entry.id, isOn(entry));
      if (error) errors.push(tExtension('switch_error', { name: entry.name, error }));
    }
    setEnabledDraft({});
    return errors;
  }

  function switchOne(id: string, enabled: boolean) {
    setMessage(null);
    setEnabledDraft((prev) => ({ ...prev, [id]: enabled }));
  }

  function switchAll(enabled: boolean) {
    setEnabledDraft(Object.fromEntries(entries.map((entry) => [entry.id, enabled])));
    setMessage(null);
  }

  return {
    entries,
    loading,
    loadFailed,
    reload,
    isOn,
    switched,
    enabledCount: entries.filter(isOn).length,
    saveSwitches,
    switchOne,
    switchAll,
    discardSwitches: () => setEnabledDraft({}),
  };
}
