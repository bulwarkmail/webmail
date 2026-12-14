'use client';

import { useCallback, useRef, useState } from 'react';
import { apiFetch } from '@/lib/browser-navigation';
import { DEFAULT_POLICY, type SettingsPolicy } from '@/lib/admin/types';
import { putPolicy } from './put-policy';

const asLoaded = (policy: SettingsPolicy) => policy;

/**
 * The admin policy as a page edits it: the draft, the copy last stored, and
 * the version this page loaded, so a save based on an older one is refused
 * instead of undoing someone else's change. `normalize` shapes every policy
 * the page gets (the defaults, a load, what a save stored).
 */
export function usePolicyDraft(normalize: (policy: SettingsPolicy) => SettingsPolicy = asLoaded) {
  const [policy, setPolicy] = useState<SettingsPolicy>(() => normalize({ ...DEFAULT_POLICY }));
  const [savedPolicy, setSavedPolicy] = useState<SettingsPolicy>(() => normalize({ ...DEFAULT_POLICY }));
  const policyETag = useRef<string | null>(null);

  /** Loads the stored policy. A network failure throws; any other failure keeps what the page has. */
  const loadPolicy = useCallback(async () => {
    const res = await apiFetch('/api/admin/policy');
    if (res.ok) {
      const data = normalize(await res.json());
      policyETag.current = res.headers.get('ETag');
      setPolicy(data);
      setSavedPolicy(data);
    }
    // Once per page: the pages pass a function made outside the component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Stores the draft; returns the error text, or null. */
  async function savePolicy(errorText: string): Promise<string | null> {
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

  return { policy, setPolicy, savedPolicy, setSavedPolicy, loadPolicy, savePolicy };
}
