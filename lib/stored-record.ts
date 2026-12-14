/**
 * A JSON object kept in localStorage under `key`, with every value passed
 * through `read`; values it returns undefined for are left out. Anything that
 * isn't such an object, or storage that can't be read, gives an empty record.
 */
export function readStoredRecord<T>(key: string, read: (value: unknown) => T | undefined): Record<string, T> {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, T> = {};
    for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
      const kept = read(value);
      if (kept !== undefined) out[name] = kept;
    }
    return out;
  } catch {
    return {};
  }
}
