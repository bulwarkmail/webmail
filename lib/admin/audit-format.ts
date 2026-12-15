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
  if (actor.delegated) return actor.name ? actor.name + ' (delegated)' : 'Delegated administrator';
  if (actor.name) return actor.name;
  return actor.via === 'password' ? 'Admin password' : '';
}

/**
 * What each audit action means, in the words of the admin panel. The log
 * keeps the ids (admin.login); people read these. In the order the log's
 * filter lists them.
 */
export const AUDIT_ACTION_LABELS: Readonly<Record<string, string>> = {
  'admin.login': 'Signed in',
  'admin.logout': 'Signed out',
  'admin.sessions_revoked': 'Administrator sessions ended',
  'admin.delegation': 'Delegated administrator access changed',
  'policy.preview': 'Saved policy opened for comparison',
  'admin.login_failed': 'Sign-in failed',
  'admin.login_blocked': 'Sign-in blocked',
  'admin.change-password': 'Password changed',
  'admin.oauth_setup': 'OAuth set up with Stalwart',
  'case.list': 'Case directory viewed',
  'case.view': 'Case record viewed',
  'admin.access_window': 'Delegated sign-in outside scheduled hours',
  'case.change_requested': 'Case record change requested',
  'retention.draft_requested': 'Retention preview save requested',
  'case.change': 'Case record changed',
  'retention.draft': 'Retention preview rules saved',
  'retention.preview': 'Retention metadata preview',
  'roles.review': 'Delegated access review completed',
  'roles.report': 'Delegated access report viewed',
  'roles.export': 'Delegated access report exported',
  'audit.export': 'Audit log export',
  'setup.finish': 'Setup finished',
  'config.update': 'Settings changed',
  'config.revert': 'Setting reset',
  'policy.update': 'User policy changed',
  'policy.import': 'Policy file imported',
  'policy.export': 'Policy file exported',
  'branding_upload': 'Branding file uploaded',
  'branding_delete': 'Branding file removed',
  'plugin.install': 'Plugin installed',
  'plugin.update': 'Plugin updated',
  'plugin.rollback': 'Plugin rolled back',
  'plugin.sign-as-installed': 'Plugins signed as installed',
  'plugin.delete': 'Plugin removed',
  'plugin.approval': 'Plugin approved',
  'plugin.approval.revoke': 'Plugin approval withdrawn',
  'theme.install': 'Theme installed',
  'theme.update': 'Theme updated',
  'theme.rollback': 'Theme rolled back',
  'theme.delete': 'Theme removed',
  'marketplace.install_theme': 'Theme installed from directory',
  'marketplace.update_theme': 'Theme updated from directory',
  'marketplace.install_plugin': 'Plugin installed from directory',
  'marketplace.update_plugin': 'Plugin updated from directory',
  'license.install': 'Licence installed',
  'license.activate': 'Licence activated',
  'license.remove': 'Licence removed',
  'license.set-sync': 'Licence sync changed',
  'license.sync-now': 'Licence sync',
  'license.support': 'Support request',
  'telemetry.set-consent': 'Usage stats changed',
  'telemetry.set-errors-consent': 'Error counts changed',
  'telemetry.set-endpoint': 'Usage stats address changed',
  'telemetry.send-now': 'Usage stats submission',
  'device.wipe.request': 'Device wipe requested',
  'device.wipe.confirm': 'Device wipe confirmed',
  'device.wipe.cancel': 'Device wipe cancelled',
  'device.forget': 'Device forgotten',
};

/** The readable name of an audit action; an unknown one keeps its id. */
export function auditActionLabel(action: string): string {
  return Object.hasOwn(AUDIT_ACTION_LABELS, action) ? AUDIT_ACTION_LABELS[action] : action;
}

const REASONS: Readonly<Record<string, string>> = {
  rate_limit: 'too many attempts',
};

/** One line for an audit entry's detail; empty when it has none. */
export function formatAuditDetail(detail: Record<string, unknown> | null | undefined): string {
  if (!detail || Object.keys(detail).length === 0) return '';
  if (detail.reason) {
    const reason = String(detail.reason);
    return Object.hasOwn(REASONS, reason) ? REASONS[reason] : reason.replace(/_/g, ' ');
  }
  // A sign-in through a mail account: what let the account in.
  if (detail.method === 'stalwart') {
    if (detail.delegated) return detail.via === 'group' ? 'Delegated group' : 'Delegated account';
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
  // plugin.sign-as-installed: the plugins and versions (the entry keeps their code hashes too).
  if (Array.isArray(detail.plugins)) {
    return shorten(detail.plugins.map((p: { id?: unknown; version?: unknown }) => `${String(p?.id)} ${String(p?.version)}`).join(', '));
  }
  // Anything else: its fields as "name: value", not the raw entry.
  return shorten(Object.entries(detail).map(([name, value]) => `${name}: ${show(value)}`).join(', '));
}
