import { scanAuditLog, type AuditFilters } from './audit';
import type { Translate } from './audit-format';
import type { AuditEntry } from './types';

const MAX_ROWS = 5_000;
const MAX_BYTES = 8 * 1024 * 1024;

export class AuditExportTooLarge extends Error {
  constructor() {
    super('Use narrower filters to export up to 5,000 entries and 8 MB at a time.');
  }
}

// Quoting by itself does not stop a spreadsheet from evaluating a cell.
export function csvCell(value: string): string {
  const unsafe = /^[\t\r\n]|^[\s\p{Cc}\p{Cf}]*[=+@\-＝＋＠－]/u.test(value);
  return `"${unsafe ? "'" : ''}${value.replaceAll('"', '""')}"`;
}

function csvRow(entry: AuditEntry): string {
  return [
    entry.ts, entry.action, entry.outcome, entry.actor?.name ?? '',
    entry.actor?.delegated ? 'delegated-' + entry.actor.via : entry.actor?.via ?? '',
    entry.ip, entry.correlationId ?? '', JSON.stringify(entry.detail),
  ].map(csvCell).join(',') + '\r\n';
}

/** A complete result or a clear error. Never download a truncated investigation. */
export async function exportAuditLog(filters: AuditFilters, format: 'csv' | 'json', words?: Translate) {
  const csv = format === 'csv';
  const parts = [csv ? 'ts,action,outcome,actor,via,ip,correlationId,detail\r\n' : '['];
  const end = csv ? '' : ']\n';
  let bytes = parts[0].length + end.length;
  let count = 0;
  await scanAuditLog(filters, entry => {
    if (count >= MAX_ROWS) throw new AuditExportTooLarge();
    const row = csv ? csvRow(entry) : (count ? ',' : '') + JSON.stringify(entry);
    bytes += Buffer.byteLength(row);
    if (bytes > MAX_BYTES) throw new AuditExportTooLarge();
    parts.push(row);
    count++;
  }, words);
  parts.push(end);
  return { body: parts.join(''), count };
}
