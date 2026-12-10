import { rename, writeFile } from 'node:fs/promises';

/**
 * Write `data` as indented JSON to `file` through a `.tmp` sibling and a
 * rename, so a reader never sees half a file. `mode` sets the permissions
 * of a newly created file. Returns the text written.
 */
export async function writeJsonAtomic(file: string, data: unknown, mode?: number): Promise<string> {
  const tmp = `${file}.tmp`;
  const text = JSON.stringify(data, null, 2);
  await writeFile(tmp, text, mode === undefined ? 'utf-8' : { encoding: 'utf-8', mode });
  await rename(tmp, file);
  return text;
}
