'use client';

import { useCallback, useRef, useState } from 'react';
import { apiFetch } from '@/lib/browser-navigation';
import { DEFAULT_POLICY, type SettingsPolicy } from '@/lib/admin/types';
import { putPolicy } from '@/components/admin/put-policy';

const asLoaded = (policy: SettingsPolicy) => policy;

/**
 * The admin policy as a page edits it: the draft, the copy last stored, and
 * the version this page loaded, so a save based on an older one is refused
 * instead of undoing someone else's change. `normalize` shapes every policy
 * the page gets (the defaults, a load, what a save stored). Until a load
 * worked the draft is the defaults, and savePolicy refuses it: it would
 * replace the stored policy with them.
 */
export function usePolicyDraft(normalize: (policy: SettingsPolicy) => SettingsPolicy = asLoaded) {
  const [policy, setPolicy] = useState<SettingsPolicy>(() => normalize({ ...DEFAULT_POLICY }));
  const [savedPolicy, setSavedPolicy] = useState<SettingsPolicy>(() => normalize({ ...DEFAULT_POLICY }));
  const policyETag = useRef<string | null>(null);
  const loaded = useRef(false);
  const [loadFailed, setLoadFailed] = useState(false);

  /** Loads the stored policy. A failure keeps what the page has, and sets loadFailed when that is only the defaults. */
  const loadPolicy = useCallback(async () => {
    try {
      const res = await apiFetch('/api/admin/policy');
      if (!res.ok) throw new Error(`Policy answered ${res.status}`);
      const data = normalize(await res.json());
      policyETag.current = res.headers.get('ETag');
      loaded.current = true;
      setLoadFailed(false);
      setPolicy(data);
      setSavedPolicy(data);
    } catch {
      setLoadFailed(!loaded.current);
    }
    // Once per page: the pages pass a function made outside the component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Stores the draft; returns the error text, or null. */
  async function savePolicy(errorText: string): Promise<string | null> {
    if (!loaded.current) return errorText;
    try {
      const result = await putPolicy(policy, policyETag);
      if (result.ok) {
        if (result.stored) {
          setPolicy(normalize(result.stored));
          setSavedPolicy(normalize(result.stored));
        } else {
          setSavedPolicy(policy);
        }
        return null;
      }
      return result.error || errorText;
    } catch {
      return errorText;
    }
  }

  return { policy, setPolicy, savedPolicy, setSavedPolicy, loadPolicy, loadFailed, savePolicy };
}
