import { strToU8, zipSync, type Zippable } from 'fflate';

/** A ZIP of these files, packed as small as it goes. */
export function zip(files: Record<string, string | Uint8Array>): Uint8Array {
  const entries: Zippable = {};
  for (const [name, value] of Object.entries(files)) entries[name] = typeof value === 'string' ? strToU8(value) : value;
  return zipSync(entries, { level: 9 });
}
