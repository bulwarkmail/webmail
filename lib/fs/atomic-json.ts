import { randomBytes } from 'node:crypto';
import { chmod, rename, unlink, writeFile } from 'node:fs/promises';

/**
 * Write `data` as indented JSON to `file` through a temporary sibling and a
 * rename, so a reader never sees half a file. Each write has its own
 * temporary name, so two writes to one file can't publish each other's
 * half-written bytes, and the temporary file is removed when the write
 * fails. `mode` sets the permissions from the moment the bytes exist.
 * Returns the text written.
 */
export async function writeJsonAtomic(file: string, data: unknown, mode?: number): Promise<string> {
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  const text = JSON.stringify(data, null, 2);
  try {
    // 'wx': a fresh file, created with `mode`; the chmod undoes the umask.
    await writeFile(tmp, text, { encoding: 'utf-8', flag: 'wx', ...(mode === undefined ? {} : { mode }) });
    if (mode !== undefined) await chmod(tmp, mode);
    await renameOver(tmp, file);
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
  return text;
}

/**
 * Windows refuses a rename onto a file another rename is replacing at that
 * moment (EPERM, EACCES, EBUSY), where POSIX replaces it atomically. The
 * desktop build runs there, so the rename is tried again for a short while.
 */
async function renameOver(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const busy = code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
      if (process.platform !== 'win32' || !busy || attempt >= 20) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10 * (attempt + 1)));
    }
  }
}
