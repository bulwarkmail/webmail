import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { headers } from 'next/headers';
import { isTracingActive } from '@/lib/tracing/config';
import { logger } from '@/lib/logger';
import { getStore, isSharedMode, type AppendLog, type LogOptions } from '@/lib/shared-store';
import { ensureStateDir, getStatePath } from './paths';
import { currentAdminActor } from './session';
import { AUDIT_ACTION_LABELS, auditActionLabel, formatAuditActor, type Translate } from './audit-format';
import { AUDIT_OUTCOMES, SENSITIVE_CONFIG_KEYS, type AuditActor, type AuditEntry, type AuditOutcome } from './types';

const REDACTED = '[redacted]';

// Config changes carry the field name separately from its values. Other
// producers use named fields, including inside arrays of server settings.
function sensitive(key: string): boolean {
  return SENSITIVE_CONFIG_KEYS.has(key) ||
    /(?:password|passwd|secret|token|credentials?|cookies?|authorization|api[_-]?key|private[_-]?key|license[_-]?key|activation[_-]?code|session[_-]?id|^sid)$/i.test(key);
}

function redactValue(value: unknown, depth: number): unknown {
  if (depth > 16) return REDACTED;
  if (typeof value === 'string') {
    // Endpoints and upstream errors can contain credentials or signed URLs.
    return value.replace(/(\b[a-z][a-z0-9+.-]{0,20}:\/\/)[^\s/?#]*@/gi, '$1')
      .replace(/(\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s?#]*)[?#]\S*/gi, '$1')
      .replace(/\b(Bearer|Basic)\s+\S+/gi, '$1 [redacted]');
  }
  if (Array.isArray(value)) return value.map(item => redactValue(item, depth + 1));
  if (!value || typeof value !== 'object') return value;
  const obj = value as Record<string, unknown>;
  return Object.fromEntries(Object.entries(obj).map(([field, item]) => {
    const key = typeof obj.key === 'string' && field !== 'key' && sensitive(obj.key) ? obj.key : field;
    return [field, redactConfigValueForAudit(key, item, depth + 1)];
  }));
}

export function redactConfigValueForAudit(key: string, value: unknown, depth = 0): unknown {
  if (sensitive(key) && value != null && value !== '') return REDACTED;
  return redactValue(value, depth);
}

/** Apply the same rules on write and before searching or returning older records. */
export function redactAuditDetail(_action: string, detail: Record<string, unknown>): Record<string, unknown> {
  // Older delegation events contained entire access policies. Audit viewers
  // need the change counts, not a second copy of the assignment report.
  if (_action === 'admin.delegation' && ('before' in detail || 'after' in detail)) {
    const counts = (value: unknown) => {
      const policy = value as { roles?: unknown[]; assignments?: unknown[] } | null;
      return { roles: policy?.roles?.length ?? 0, assignments: policy?.assignments?.length ?? 0 };
    };
    return { previousCounts: counts(detail.before), currentCounts: counts(detail.after) };
  }
  return redactValue(detail, 0) as Record<string, unknown>;
}

function outcomeFor(action: string, detail: Record<string, unknown>): AuditOutcome {
  if (action === 'admin.login_blocked' || action.endsWith('.denied')) return 'denied';
  if (action === 'admin.login_failed' || detail.ok === false || detail.success === false) return 'failure';
  return detail.ok === true || detail.success === true || Object.hasOwn(AUDIT_ACTION_LABELS, action) ? 'success' : 'unknown';
}

const requestIds = new WeakMap<object, string>();
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id) && !/^0+$/.test(id);

/** Reuse the active trace or assign a random id per request, never a session id. */
export async function auditCorrelationId(): Promise<string> {
  if (isTracingActive()) {
    const { trace } = await import('@opentelemetry/api');
    const traceId = trace.getActiveSpan()?.spanContext().traceId;
    if (validId(traceId)) return traceId;
  }
  try {
    const request = await headers();
    let id = requestIds.get(request);
    if (!id) {
      id = randomBytes(16).toString('hex');
      requestIds.set(request, id);
    }
    return id;
  } catch {
    // Setup jobs and tests may run outside a Next request.
    return randomBytes(16).toString('hex');
  }
}

const MAX_LOG_SIZE = 10 * 1024 * 1024; // 10 MB
const MAX_ROTATIONS = 3;
const AUDIT_LOG_FILE = 'audit.log';

/**
 * The audit log (#1066). Local mode: <state dir>/audit.log, rotated at
 * 10 MB to .1 … .3; the admin page reads all four, so an entry stays in
 * view until it is deleted from disk. Shared mode: one log for every
 * replica, keeping the newest 50 000 entries (about what one 10 MB file
 * holds), and a second one for refused sign-ins (ATTEMPT_ACTIONS).
 */
export const AUDIT_LOG_OPTIONS: LogOptions = {
  local: { path: () => getStatePath(AUDIT_LOG_FILE), maxBytes: MAX_LOG_SIZE, rotations: MAX_ROTATIONS },
  maxEntries: 50_000,
};

function auditStore(): AppendLog {
  return getStore().log('audit', AUDIT_LOG_OPTIONS);
}

/**
 * Sign-ins that didn't get in. Anyone can cause them, so with a shared store,
 * where a log keeps a number of lines, they have one of their own: however
 * many there are, what admins did stays. Read together with the other.
 */
const ATTEMPT_ACTIONS = new Set(['admin.login_failed', 'admin.login_blocked']);
const ATTEMPTS_LOG_OPTIONS: LogOptions = {
  // Never written in local mode; the log interface asks for one.
  local: { path: () => getStatePath('audit-attempts.log'), maxBytes: MAX_LOG_SIZE, rotations: MAX_ROTATIONS },
  maxEntries: 10_000,
};

function attemptsStore(): AppendLog {
  return getStore().log('audit-attempts', ATTEMPTS_LOG_OPTIONS);
}

const timeOf = (line: string) => /"ts":"([^"]*)"/.exec(line)?.[1] ?? '';

/** Every line the store holds, oldest first (local mode: the current file). */
export async function readAuditLines(): Promise<string[]> {
  if (!isSharedMode()) return auditStore().readAll();
  const [lines, attempts] = await Promise.all([auditStore().readAll(), attemptsStore().readAll()]);
  if (attempts.length === 0) return lines;
  // Both are in order: merged by time, so neither has to be sorted.
  const merged: string[] = [];
  let next = 0;
  for (const line of lines) {
    const time = timeOf(line);
    while (next < attempts.length && timeOf(attempts[next]) < time) merged.push(attempts[next++]);
    merged.push(line);
  }
  return merged.concat(attempts.slice(next));
}

/**
 * Append an audit entry to the admin audit log. Stored under the state dir
 * so it remains writable when the config dir is mounted read-only.
 *
 * `actor` is who the entry is by. Left out, it is the admin session of the
 * request the entry is written in. A caller passes it when that session is
 * not in the request's cookies (a sign-in sets it, a sign-out has removed
 * it), and `null` when the action is nobody's admin session's: a device
 * confirming a wipe, a refused sign-in.
 */
export async function auditLog(
  action: string,
  detail: Record<string, unknown>,
  ip: string,
  actor?: AuditActor | null,
  options: { outcome?: AuditOutcome; correlationId?: string; requirePersistence?: boolean } = {},
): Promise<void> {
  const shared = isSharedMode();
  if (!shared) await ensureStateDir();

  let by = actor;
  if (by === undefined) {
    // An entry that can't be given a name is written without one.
    try {
      by = await currentAdminActor();
    } catch {
      by = undefined;
    }
  }
  const entry: AuditEntry = {
    ts: new Date().toISOString(),
    action,
    outcome: options.outcome ?? outcomeFor(action, detail),
    correlationId: validId(options.correlationId) ? options.correlationId : await auditCorrelationId(),
    detail: redactAuditDetail(action, detail),
    ip,
    ...(by ? { actor: by } : {}),
  };

  try {
    // One line per entry; the store rotates the local file (audit.log.3 →
    // deleted, .2 → .3, .1 → .2, audit.log → .1) once it passes 10 MB.
    await (shared && ATTEMPT_ACTIONS.has(action) ? attemptsStore() : auditStore()).append(JSON.stringify(entry));
  } catch (error) {
    if (options.requirePersistence) throw error;
    logger.error('Failed to write audit log', {
      error: error instanceof Error ? error.message : 'Unknown error',
      // With a shared store that is down, the entry is kept in the server log.
      ...(shared ? { entry } : {}),
    });
  }
  // LOG_FORMAT=json shippers see the same id and redacted detail.
  logger.info(`audit: ${action}`, { audit: entry });
}

/** Read one file at a time, starting with the current local or shared log. */
async function* auditFiles(): AsyncGenerator<string[]> {
  yield await readAuditLines();
  if (isSharedMode()) return;
  const file = path.resolve(AUDIT_LOG_OPTIONS.local.path());
  for (let i = 1; i <= AUDIT_LOG_OPTIONS.local.rotations; i++) {
    try {
      yield (await readFile(`${file}.${i}`, 'utf-8')).split('\n');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

function parseEntry(line: string): AuditEntry | null {
  let row: AuditEntry;
  try { row = JSON.parse(line); } catch { return null; }
  if (!row || typeof row.ts !== 'string' || !Number.isFinite(Date.parse(row.ts)) ||
      typeof row.action !== 'string' || typeof row.ip !== 'string') return null;
  const detail = row.detail && typeof row.detail === 'object' && !Array.isArray(row.detail)
    ? redactAuditDetail(row.action, row.detail) : {};
  // Never spread a stored record or an old session into a response.
  const entry: AuditEntry = {
    ts: row.ts, action: row.action, detail, ip: row.ip,
    outcome: AUDIT_OUTCOMES.includes(row.outcome) ? row.outcome : outcomeFor(row.action, detail),
  };
  if (validId(row.correlationId)) entry.correlationId = row.correlationId;
  if (row.actor && ['password', 'account_list', 'group', 'superuser'].includes(row.actor.via)) {
    entry.actor = { via: row.actor.via, ...(row.actor.delegated === true && { delegated: true }) };
    if (typeof row.actor.name === 'string') entry.actor.name = row.actor.name;
  }
  return entry;
}

export interface AuditFilters {
  q?: string;
  actor?: string;
  action?: string;
  outcome?: AuditOutcome;
  /** Inclusive UTC calendar dates, YYYY-MM-DD. */
  from?: string;
  to?: string;
}

/**
 * Filtering always sees the same redacted fields as the admin. Keep only the requested rows.
 * With `words` (admin.logs in the admin's language), q and actor also match the names the
 * admin reads, not only the English ones.
 */
export async function scanAuditLog(filters: AuditFilters, visit: (entry: AuditEntry) => void, words?: Translate): Promise<void> {
  const q = filters.q?.toLowerCase();
  const actor = filters.actor?.toLowerCase();
  const from = filters.from ? Date.parse(filters.from) : -Infinity;
  const until = filters.to ? Date.parse(filters.to) + 86_400_000 : Infinity;
  for await (const lines of auditFiles()) {
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i]) continue;
      const entry = parseEntry(lines[i]);
      if (!entry || (filters.action && entry.action !== filters.action) ||
          (filters.outcome && entry.outcome !== filters.outcome)) continue;
      const time = Date.parse(entry.ts);
      if (time < from || time >= until) continue;
      const who = formatAuditActor(entry.actor).toLowerCase();
      const shown = words ? formatAuditActor(entry.actor, words).toLowerCase() : '';
      if (actor && !who.includes(actor) && !shown.includes(actor) && entry.actor?.via !== actor) continue;
      if (q && !who.includes(q) && !shown.includes(q) && ![entry.action, auditActionLabel(entry.action, undefined, entry.detail),
        words && auditActionLabel(entry.action, words, entry.detail), entry.ip, entry.correlationId,
        entry.actor?.via, entry.outcome, JSON.stringify(entry.detail)].some(value => value?.toLowerCase().includes(q))) continue;
      visit(entry);
    }
  }
}

export async function readAuditLog(page = 1, limit = 50, filters: AuditFilters | string = {}, words?: Translate): Promise<{ entries: AuditEntry[]; total: number }> {
  const entries: AuditEntry[] = [];
  const start = (page - 1) * limit;
  let total = 0;
  await scanAuditLog(typeof filters === 'string' ? { action: filters } : filters, entry => {
    if (total >= start && entries.length < limit) entries.push(entry);
    total++;
  }, words);
  return { entries, total };
}
