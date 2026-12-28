/**
 * "Save all attachments to a folder", with the File System Access API.
 *
 * These writes don't pass saveBlobAs (lib/download-guard.ts), the backstop of
 * the device policies, so the caller's `allowed` is asked before each file:
 * a policy that turns on while the files are written stops the rest.
 *
 * The folder handle is an interface, not the DOM type, so the desktop bridge
 * or a test can supply its own.
 */

import { numberedName, uniqueName } from '@/lib/files-sync/names';

export interface WritableFile {
  write(data: Blob | BufferSource): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

export interface FolderFile {
  createWritable(): Promise<WritableFile>;
}

export interface FolderHandle {
  name: string;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FolderFile>;
  /** A folder inside this one; needed for items saved into sub-folders (`dir`). */
  getDirectoryHandle?(name: string, options?: { create?: boolean }): Promise<FolderHandle>;
  removeEntry?(name: string): Promise<void>;
}

type DirectoryPicker = (options?: { mode?: 'read' | 'readwrite'; id?: string; startIn?: string }) => Promise<FolderHandle>;

/** Whether this browser can ask for a folder. Without it the zip download is all there is. */
export function canPickFolder(): boolean {
  return typeof window !== 'undefined' && typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
}

/**
 * Asks where to save. Call it straight from the click, before any await: the
 * browser only shows the picker for a user action. Rejects with an AbortError
 * when the user closes the picker (isDownloadCancelled in ./download-progress tells).
 */
export function pickFolder(): Promise<FolderHandle> {
  const picker = (window as unknown as { showDirectoryPicker: DirectoryPicker }).showDirectoryPicker;
  return picker.call(window, { mode: 'readwrite', id: 'bulwark-attachments', startIn: 'downloads' });
}

/** The name's nth alternative (see numberedName), the name itself being the 0th. */
const nthName = (base: string, n: number) => (n === 0 ? base : numberedName(base, n));

/**
 * Names safe and unique within one batch, for the zip's entries: what
 * unpacks the zip may follow a path in a name, so none has one, and Windows
 * and macOS take "Report.pdf" and "report.pdf" for the same file.
 */
export function createUniqueNamer(fallback = 'attachment'): (raw: string) => string {
  const used = new Set<string>();
  return (raw) => {
    const base = safeFileName(raw, fallback);
    const name = uniqueName(base, (taken) => used.has(taken.toLowerCase()));
    used.add(name.toLowerCase());
    return name;
  };
}

/** Names Windows keeps for devices, with any extension: NUL.txt is NUL. */
const RESERVED_STEM = /^(con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/i;
/** Names and extensions the shell acts on, which browsers refuse to create. */
const SHELL_NAMES = new Set(['desktop.ini', 'thumbs.db', 'autorun.inf']);
// Endings Windows or the shell acts on by itself.
const SHELL_EXTENSIONS = new Set([
  '.lnk', '.url', '.website', '.scf', '.library-ms', '.searchconnector-ms', '.search-ms', '.settingcontent-ms',
  '.appref-ms', '.theme', '.shs', '.local', '.pif', '.shb', '.cpl', '.inf',
]);
/** A file system's limit is 255 bytes. Below it, leaving room for " (n)". */
const MAX_NAME_BYTES = 240;

function truncateName(name: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(name).length <= maxBytes) return name;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 && encoder.encode(name.slice(dot)).length <= 32 ? name.slice(dot) : '';
  let room = maxBytes - encoder.encode(ext).length;
  let stem = '';
  // By code point, so a character is never cut in half.
  for (const char of ext ? name.slice(0, dot) : name) {
    room -= encoder.encode(char).length;
    if (room < 0) break;
    stem += char;
  }
  return stem.trimEnd() + ext;
}

/**
 * A name the folder will take: no path parts a sender could smuggle in, no
 * characters a file system refuses, and nothing Windows or the shell treats as
 * special. Renamed, so the attachment is still saved.
 */
export function safeFileName(raw: string, fallback: string): string {
  // A whole path ("C:\\Users\\…", "../x") gives its last part. In a name like "Report 1/2.pdf" the slash is a character.
  const isPath = /^(?:[\\/]|[a-z]:[\\/])|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(raw);
  const leaf = isPath ? raw.split(/[\\/]/).pop() ?? '' : raw.replace(/[\\/]/g, '_');
  // Shortened first, with room for what may be added: the checks below are about the name as it is written.
  // Windows drops trailing dots and spaces, so none may be left.
  // eslint-disable-next-line no-control-regex
  const cleaned = truncateName(leaf.replace(/[<>:"|?*\x00-\x1f]/g, '_').trim(), MAX_NAME_BYTES - '_.txt'.length)
    .replace(/[.\s]+$/, '');
  if (!cleaned) return fallback;
  const lower = cleaned.toLowerCase();
  const stem = lower.split('.')[0];
  const safe = RESERVED_STEM.test(stem) || SHELL_NAMES.has(lower) ? `_${cleaned}` : cleaned;
  // Windows takes the last dot for the ending, also when the name starts with it. ".local" is an ordinary folder.
  const dot = lower.lastIndexOf('.');
  return dot >= 0 && lower !== '.local' && SHELL_EXTENSIONS.has(lower.slice(dot)) ? `${safe}.txt` : safe;
}

/** The folder or the browser refused this name, which says nothing about the next file. */
function isNameRefused(error: unknown): boolean {
  const kind = (error as { name?: unknown } | null)?.name;
  return kind === 'TypeError' || kind === 'SecurityError';
}

async function existsInFolder(folder: FolderHandle, name: string): Promise<boolean> {
  try {
    await folder.getFileHandle(name);
    return true;
  } catch (error) {
    const kind = (error as { name?: unknown } | null)?.name;
    if (kind === 'NotFoundError') return false;
    // A sub-folder of that name: taken as well.
    if (kind === 'TypeMismatchError') return true;
    throw error;
  }
}

/** The first of the name's alternatives neither this batch nor the folder has. */
async function freeFileName(folder: FolderHandle, base: string, claimed: ReadonlySet<string>): Promise<string> {
  let n = 0;
  while (claimed.has(nthName(base, n)) || await existsInFolder(folder, nthName(base, n))) n++;
  return nthName(base, n);
}

export interface FolderSaveItem {
  name: string;
  /**
   * Sub-folders to save it in, outermost first (a folder downloaded from
   * Files). They are made as needed; a top folder whose name is taken in the
   * chosen folder gets a free name, " (1)", so nothing is mixed into it.
   */
  dir?: readonly string[];
  /** Its size, for the progress. */
  size?: number;
  /**
   * The file's content, or null when it has none to save. Fetched only when
   * its turn comes. A slow one is best stopped by the run's `signal` too.
   */
  read: () => Promise<Blob | BufferSource | null>;
}

export interface FolderSaveResult {
  folder: string;
  total: number;
  saved: number;
  /** Files that couldn't be read from the server, or whose name was refused; the rest still went. */
  skipped: number;
  /** Why the run ended early, when it did. */
  stopped: 'policy' | 'write' | null;
}

export interface FolderSaveOptions {
  /** Stops before the next file is fetched or written; the run then rejects with an AbortError. */
  signal?: AbortSignal;
  /** 0..1 by size (by count without sizes), and the file being saved. */
  onProgress?: (progress: { progress: number; current?: string }) => void;
  /** Folders to make even when no file goes in them, as `dir` paths. */
  emptyFolders?: readonly (readonly string[])[];
}

/** Whether the name is taken in the folder, by a file or a folder. */
async function folderNameTaken(folder: FolderHandle, name: string): Promise<boolean> {
  if (await existsInFolder(folder, name)) return true;
  try {
    await folder.getDirectoryHandle!(name);
    return true;
  } catch (error) {
    // Anything but "not there" (a refused name among them): not this one.
    return (error as { name?: unknown } | null)?.name !== 'NotFoundError';
  }
}

/**
 * Finds or makes the sub-folders of one item. Top folders get a name not yet
 * taken in the chosen folder, once per run; those inside are new with them.
 */
function folderMaker(root: FolderHandle) {
  const made = new Map<string, Promise<FolderHandle>>();
  const topNames = new Set<string>();
  const get = (dir: readonly string[]): Promise<FolderHandle> => {
    if (dir.length === 0) return Promise.resolve(root);
    const key = dir.join('/');
    let pending = made.get(key);
    if (!pending) {
      pending = (async () => {
        const parent = await get(dir.slice(0, -1));
        if (!parent.getDirectoryHandle) throw new TypeError('This folder takes no sub-folders');
        let name = safeFileName(dir[dir.length - 1], 'folder');
        if (dir.length === 1) {
          let n = 0;
          while (topNames.has(nthName(name, n)) || await folderNameTaken(root, nthName(name, n))) n++;
          name = nthName(name, n);
          topNames.add(name);
        }
        return parent.getDirectoryHandle(name, { create: true });
      })();
      made.set(key, pending);
      // A folder that failed is tried again by the next file that needs it.
      pending.catch(() => made.delete(key));
    }
    return pending;
  };
  return get;
}

/**
 * Writes the files one at a time. A file that can't be fetched or whose name is
 * refused is skipped, like in the zip. A write that fails stops the run, because
 * the next one would fail the same way (disk full, permission gone), and the
 * result says how many made it. A file already in the folder is never overwritten.
 */
export async function saveFilesToFolder(
  root: FolderHandle,
  items: readonly FolderSaveItem[],
  allowed: () => boolean,
  options: FolderSaveOptions = {},
): Promise<FolderSaveResult> {
  const { signal, onProgress } = options;
  const result: FolderSaveResult = { folder: root.name, total: items.length, saved: 0, skipped: 0, stopped: null };
  // Names this run took, per sub-folder.
  const claimedIn = new Map<string, Set<string>>();
  const folderFor = folderMaker(root);
  const abortIfAsked = () => {
    if (signal?.aborted) throw new DOMException('The download was canceled', 'AbortError');
  };
  const totalBytes = items.reduce((sum, item) => sum + (item.size ?? 0), 0);
  let done = 0;
  let doneBytes = 0;
  const report = (current?: string) => onProgress?.({
    progress: totalBytes > 0 ? doneBytes / totalBytes : items.length > 0 ? done / items.length : 1,
    current,
  });

  for (const dir of options.emptyFolders ?? []) {
    abortIfAsked();
    // Nothing is lost when an empty folder can't be made.
    await folderFor(dir).catch(() => {});
  }

  for (const item of items) {
    abortIfAsked();
    report(item.dir?.length ? `${item.dir.join('/')}/${item.name}` : item.name);
    const advance = () => { done += 1; doneBytes += item.size ?? 0; };
    if (!allowed()) {
      result.stopped = 'policy';
      return result;
    }

    let data: Blob | BufferSource | null;
    try {
      data = await item.read();
    } catch {
      data = null;
    }
    abortIfAsked();
    if (data === null) {
      result.skipped += 1;
      advance();
      continue;
    }
    // The policy may have changed during the fetch, and nothing is on disk yet.
    if (!allowed()) {
      result.stopped = 'policy';
      return result;
    }

    let name: string | null = null;
    let writable: WritableFile | null = null;
    let folder: FolderHandle | null = null;
    try {
      folder = await folderFor(item.dir ?? []);
      const dirKey = (item.dir ?? []).join('/');
      const claimed = claimedIn.get(dirKey) ?? new Set<string>();
      claimedIn.set(dirKey, claimed);
      name = await freeFileName(folder, safeFileName(item.name, 'attachment'), claimed);
      claimed.add(name);
      const file = await folder.getFileHandle(name, { create: true });
      writable = await file.createWritable();
      await writable.write(data);
      await writable.close();
      result.saved += 1;
      advance();
    } catch (error) {
      await writable?.abort?.().catch(() => {});
      // getFileHandle created an empty file; don't leave it looking saved.
      if (name && folder) await folder.removeEntry?.(name).catch(() => {});
      if (isNameRefused(error)) {
        result.skipped += 1;
        advance();
        continue;
      }
      result.stopped = 'write';
      return result;
    }
  }
  return result;
}
