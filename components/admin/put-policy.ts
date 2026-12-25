import type { RefObject } from 'react';
import { apiFetch } from '@/lib/browser-navigation';
import type { SettingsPolicy } from '@/lib/admin/types';

export type PolicyPutResult =
  | { ok: true; stored: SettingsPolicy | null }
  | { ok: false; error: string | undefined };

/**
 * Stores the admin policy, guarded by the ETag the page last read, and keeps
 * the new ETag in `etag`. On success `stored` is the policy as the server
 * kept it (it sanitises; continue from that), null when it sent none back.
 * A network failure throws.
 */
export async function putPolicy(policy: SettingsPolicy, etag: RefObject<string | null>): Promise<PolicyPutResult> {
  const res = await apiFetch('/api/admin/policy', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...(etag.current ? { 'If-Match': etag.current } : {}) },
    body: JSON.stringify(policy),
  });
  if (res.ok) {
    etag.current = res.headers.get('ETag');
    const stored = ((await res.json().catch(() => null)) as { policy?: SettingsPolicy } | null)?.policy ?? null;
    return { ok: true, stored };
  }
  const data = await res.json().catch(() => ({}));
  return { ok: false, error: data.error };
}
