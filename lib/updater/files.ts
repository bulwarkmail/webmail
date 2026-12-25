import { constants } from 'node:fs';
import { chmod, open, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { isConfigReadOnly } from '@/lib/admin/paths';
import { LOG_ID_PATTERN, parseHeartbeat, parseHistory, parseStatus } from './validate';
import type {
  UpdaterAction, UpdaterHeartbeat, UpdaterOverview, UpdaterRun, UpdaterSettings, UpdaterStatus,
} from './types';
import { utcDate } from '@/lib/utc-date';

/**
 * The webmail's side of the shared directory with the host's update agent
 * (BULWARK_UPDATER_DIR, /run/bulwark-updater in the container): `out/` is
 * the agent's and only read here, `in/` takes the settings and requests.
 * Nothing is cached: the files are small, and during an update the old and
 * the new container both read them.
 */

/** The agent counts as present while its heartbeat is younger than this. */
export const HEARTBEAT_MAX_AGE_MS = 90_000;

const LIMITS = {
  heartbeat: 4 * 1024,
  status: 256 * 1024,
  history: 512 * 1024,
};
export const LOG_MAX_BYTES = 256 * 1024;

/** The shared directory, or null without one (plain compose, Kubernetes, several instances). */
export function updaterDir(): string | null {
  const dir = process.env.BULWARK_UPDATER_DIR?.trim();
  if (!dir || !path.isAbsolute(dir)) return null;
  return path.normalize(dir);
}

/**
 * Up to `limit` bytes of a regular file inside `out/`, or null. Never
 * follows a symlink, and never reads a file whose real path leaves `out/`.
 * `tail` reads the end of a larger file instead of refusing it.
 */
async function readOutFile(relative: string, limit: number, { tail = false } = {}): Promise<Buffer | null> {
  const dir = updaterDir();
  if (!dir) return null;
  const outDir = path.join(dir, 'out');
  const file = path.join(outDir, relative);
  if (!file.startsWith(outDir + path.sep)) return null;
  let handle;
  try {
    const [realOut, realFile] = await Promise.all([realpath(outDir), realpath(file)]);
    if (!realFile.startsWith(realOut + path.sep)) return null;
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    const info = await handle.stat();
    if (!info.isFile()) return null;
    if (info.size > limit && !tail) return null;
    const length = Math.min(info.size, limit);
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, info.size - length);
    return buffer.subarray(0, bytesRead);
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function readOutJson(name: string, limit: number): Promise<unknown> {
  const data = await readOutFile(name, limit);
  if (!data) return null;
  try {
    return JSON.parse(data.toString('utf8'));
  } catch {
    return null;
  }
}

export async function readHeartbeat(): Promise<UpdaterHeartbeat | null> {
  return parseHeartbeat(await readOutJson('heartbeat.json', LIMITS.heartbeat));
}

export function isHeartbeatFresh(heartbeat: UpdaterHeartbeat | null, now = Date.now()): boolean {
  if (!heartbeat) return false;
  const age = now - Date.parse(heartbeat.at);
  // A heartbeat from the future is fine within the same margin (clock steps).
  return Math.abs(age) < HEARTBEAT_MAX_AGE_MS;
}

/** Whether a host-side update agent looks after this container right now. */
export async function isAgentPresent(now = Date.now()): Promise<boolean> {
  if (!updaterDir()) return false;
  return isHeartbeatFresh(await readHeartbeat(), now);
}

export async function readStatus(): Promise<UpdaterStatus | null> {
  return parseStatus(await readOutJson('status.json', LIMITS.status));
}

export async function readHistory(): Promise<UpdaterRun[]> {
  return parseHistory(await readOutJson('history.json', LIMITS.history));
}

/**
 * The log of one run as text, its last 256 KiB at most, or null when the id
 * isn't one the agent makes or there is no such log.
 */
export async function readRunLog(id: string): Promise<string | null> {
  if (!LOG_ID_PATTERN.test(id)) return null;
  const data = await readOutFile(path.join('logs', `${id}.log`), LOG_MAX_BYTES, { tail: true });
  return data ? data.toString('utf8') : null;
}

export async function readOverview(now = Date.now()): Promise<UpdaterOverview> {
  const configured = updaterDir() !== null;
  const settingsLocked = isConfigReadOnly();
  if (!configured) {
    return { configured, present: false, heartbeat: null, status: null, history: [], settingsLocked };
  }
  const heartbeat = await readHeartbeat();
  const present = isHeartbeatFresh(heartbeat, now);
  if (!present) return { configured, present, heartbeat, status: null, history: [], settingsLocked };
  const [status, history] = await Promise.all([readStatus(), readHistory()]);
  return { configured, present, heartbeat, status, history, settingsLocked };
}

/** Writes `in/<name>` whole or not at all: a temp file next to it, then a rename. */
async function writeInFile(name: 'settings.json' | 'request.json', value: unknown): Promise<void> {
  const dir = updaterDir();
  if (!dir) throw new Error('BULWARK_UPDATER_DIR is not set');
  const inDir = path.join(dir, 'in');
  const tmp = path.join(inDir, `.${name}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(tmp, `${JSON.stringify(value)}\n`, { mode: 0o644, flag: 'wx' });
    // The mode passed to writeFile is masked by the umask; the agent reads as root either way, but say it.
    await chmod(tmp, 0o644);
    await rename(tmp, path.join(inDir, name));
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
}

/**
 * The seq of the file the webmail wrote last, or 0. The agent may have taken
 * that file without having published its status yet, so the next seq has to
 * be above it as well as above the one in the status.
 */
async function writtenSeq(name: 'settings.json' | 'request.json'): Promise<number> {
  const dir = updaterDir();
  if (!dir) return 0;
  let handle;
  try {
    handle = await open(path.join(dir, 'in', name), constants.O_RDONLY | constants.O_NOFOLLOW);
    const info = await handle.stat();
    if (!info.isFile() || info.size > 4096) return 0;
    const seq = (JSON.parse(await handle.readFile('utf8')) as { seq?: unknown }).seq;
    return typeof seq === 'number' && Number.isSafeInteger(seq) && seq > 0 ? seq : 0;
  } catch {
    return 0;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/** How far above the last seq it took the agent accepts the next one. */
const MAX_SEQ_STEP = 1000;

/** The agent's number can't be followed by another one, so it takes nothing more from the webmail. */
export class UpdaterSeqError extends Error {
  constructor() {
    super('The updater takes no more changes from the webmail until its counter starts again. Run sudo bulwark channel stable (or the channel you use) on the host, then try again.');
    this.name = 'UpdaterSeqError';
  }
}

/**
 * The seq for the next file. One in the folder that is further ahead than the
 * agent accepts was never taken and doesn't count.
 */
async function nextSeq(name: 'settings.json' | 'request.json', taken: number): Promise<number> {
  const written = await writtenSeq(name);
  const seq = (written > taken && written < taken + MAX_SEQ_STEP ? written : taken) + 1;
  if (!Number.isSafeInteger(seq)) throw new UpdaterSeqError();
  return seq;
}

/** Hands new settings to the agent; returns the seq it will report once it took them. */
export async function writeSettings(settings: UpdaterSettings, status: UpdaterStatus): Promise<number> {
  const seq = await nextSeq('settings.json', status.settingsSeq);
  await writeInFile('settings.json', {
    schema: 1,
    seq,
    channel: settings.channel,
    window: { start: settings.window.start, end: settings.window.end },
    timezone: settings.timezone,
    securityImmediately: settings.securityImmediately,
    osUpdates: settings.osUpdates,
    osReboot: settings.osReboot,
  });
  return seq;
}

/** Asks the agent to do `action`; returns the seq it will report once it took the request. */
export async function writeRequest(action: UpdaterAction, status: UpdaterStatus, now = new Date()): Promise<number> {
  const seq = await nextSeq('request.json', status.requestSeq);
  await writeInFile('request.json', {
    schema: 1,
    seq,
    at: utcDate(now),
    action,
  });
  return seq;
}
