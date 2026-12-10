import type { AuditActor } from './types';

const MAX_LENGTH = 100;

function show(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value) ?? 'nothing';
}

function shorten(text: string): string {
  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH)}…` : text;
}

/**
 * Who an audit entry is by: the mail account that opened the admin session,
 * or the shared admin password, which names no one. Empty when the entry was
 * written in no admin session (a refused sign-in, a device's report) or
 * before entries recorded it.
 */
export function formatAuditActor(actor: AuditActor | null | undefined): string {
  if (!actor) return '';
  if (actor.name) return actor.name;
  return actor.via === 'password' ? 'Admin password' : '';
}

/** One line for an audit entry's detail; empty when it has none. */
export function formatAuditDetail(detail: Record<string, unknown> | null | undefined): string {
  if (!detail || Object.keys(detail).length === 0) return '';
  if (detail.reason) return String(detail.reason);
  // A sign-in through a mail account: what let the account in.
  if (detail.method === 'stalwart') {
    if (detail.via === 'group') return shorten(`Admin group ${show(detail.group)}`);
    return detail.via === 'account_list' ? 'Admin account' : 'Stalwart admin';
  }
  if (typeof detail.key === 'string') {
    // config.revert logs { key, oldValue }; other entries { key, old, new }.
    if ('oldValue' in detail) return shorten(`${detail.key}: reverted from ${show(detail.oldValue)}`);
    return shorten(`${detail.key}: ${show(detail.old)} → ${show(detail.new)}`);
  }
  if (Array.isArray(detail.changes)) {
    return shorten(detail.changes.map((c: { key?: unknown }) => String(c?.key)).join(', '));
  }
  if (detail.restrictionCount !== undefined) return `${detail.restrictionCount} restriction(s)`;
  // Anything else: its fields as "name: value", not the raw entry.
  return shorten(Object.entries(detail).map(([name, value]) => `${name}: ${show(value)}`).join(', '));
}
