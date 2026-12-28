import { apiFetch } from '@/lib/browser-navigation';

/** `error` is the server's text; undefined when it gave none, or when the request itself failed. */
export type ConfigSaveResult = { ok: true } | { ok: false; error: string | undefined };

async function send(method: 'PATCH' | 'DELETE', body: Record<string, unknown>): Promise<ConfigSaveResult> {
  try {
    const res = await apiFetch('/api/admin/config', {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.ok) return { ok: true };
    const data = await res.json().catch(() => null);
    return { ok: false, error: data?.error };
  } catch {
    return { ok: false, error: undefined };
  }
}

/** Stores these values in the admin config; other keys keep theirs. Never throws. */
export function saveConfig(values: Record<string, unknown>): Promise<ConfigSaveResult> {
  return send('PATCH', values);
}

/** Removes the admin's value of a key, so the environment's or the default counts again. Never throws. */
export function revertConfig(key: string): Promise<ConfigSaveResult> {
  return send('DELETE', { key });
}
