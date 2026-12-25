import type { AuditActor } from './types';

const MAX_LENGTH = 100;

/**
 * The words of the audit log in the admin's language: admin.logs in the
 * catalog. Without one the formatters write English, which the server's
 * search (audit.ts) matches entries against.
 */
export type Translate = (key: string, values?: Record<string, string | number>) => string;

/** The English of those words, as admin.logs has them (a test holds the two together). */
export const AUDIT_WORDS: Readonly<Record<string, string>> = {
  actor_delegated: '{name} (delegated)',
  actor_delegated_unnamed: 'Delegated administrator',
  actor_password: 'Admin password',
  detail_nothing: 'nothing',
  reason_rate_limit: 'too many attempts',
  detail_delegated_group: 'Delegated group',
  detail_delegated_account: 'Delegated account',
  detail_admin_group: 'Admin group {group}',
  detail_admin_account: 'Admin account',
  detail_stalwart_admin: 'Stalwart admin',
  detail_reverted: '{key}: reverted from {value}',
  detail_change: '{key}: {old} → {new}',
  detail_restrictions: '{count} restriction(s)',
  action_plugin_approved: 'Plugin approved',
  action_plugin_denied: 'Plugin denied',
};

function say(t: Translate | undefined, key: string, values: Record<string, string | number> = {}): string {
  if (t) return t(key, values);
  return AUDIT_WORDS[key].replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]));
}

function show(value: unknown, t?: Translate): string {
  return typeof value === 'string' ? value : JSON.stringify(value) ?? say(t, 'detail_nothing');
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
export function formatAuditActor(actor: AuditActor | null | undefined, t?: Translate): string {
  if (!actor) return '';
  if (actor.delegated) return actor.name ? say(t, 'actor_delegated', { name: actor.name }) : say(t, 'actor_delegated_unnamed');
  if (actor.name) return actor.name;
  return actor.via === 'password' ? say(t, 'actor_password') : '';
}

/**
 * What each audit action means, in the words of the admin panel. The log
 * keeps the ids (admin.login); people read these, in their language from
 * admin.logs under auditActionKey. In the order the log's filter lists them.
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
  'admin.change-password_failed': 'Password change failed',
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
  'mail_proxy.save': 'Mail server saved',
  'mail_proxy.remove': 'Mail server removed',
  'policy.update': 'User policy changed',
  'policy.import': 'Policy file imported',
  'policy.export': 'Policy file exported',
  'branding_upload': 'Branding file uploaded',
  'branding_delete': 'Branding file removed',
  'plugin.install': 'Plugin installed',
  'plugin.update': 'Plugin updated',
  'plugin.config': 'Plugin settings changed',
  'plugin.rollback': 'Plugin rolled back',
  'plugin.sign-as-installed': 'Plugins signed as installed',
  'plugin.delete': 'Plugin removed',
  'plugin.approval': 'Plugin approved or denied',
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
  'updater.settings': 'Update settings changed',
  'updater.check': 'Update check requested',
  'updater.update': 'Update requested',
  'updater.rollback': 'Rollback requested',
  'updater.restart': 'Restart requested',
  'updater.reboot': 'Host reboot requested',
  'device.wipe.request': 'Device wipe requested',
  'device.wipe.confirm': 'Device wipe confirmed',
  'device.wipe.cancel': 'Device wipe cancelled',
  'device.forget': 'Device forgotten',
};

/** The catalog key of an action's name in admin.logs: action_ and its id, other characters as _. */
export function auditActionKey(action: string): string {
  return 'action_' + action.replace(/[^a-z0-9]+/gi, '_');
}

/**
 * How a plugin approval was decided, as its word in admin.logs: the log keeps
 * one action for both (plugin-approvals/route.ts) and the decision in its detail.
 */
const APPROVAL_DECISIONS: Readonly<Record<string, string>> = {
  approved: 'action_plugin_approved',
  denied: 'action_plugin_denied',
};

/**
 * The readable name of an audit action; an unknown one keeps its id. Given the
 * entry's detail, a plugin approval says whether it approved or denied.
 */
export function auditActionLabel(action: string, t?: Translate, detail?: Record<string, unknown> | null): string {
  if (!Object.hasOwn(AUDIT_ACTION_LABELS, action)) return action;
  const decision = action === 'plugin.approval' ? String(detail?.decision) : '';
  if (Object.hasOwn(APPROVAL_DECISIONS, decision)) return say(t, APPROVAL_DECISIONS[decision]);
  return t ? t(auditActionKey(action)) : AUDIT_ACTION_LABELS[action];
}

/** Reasons the log names in words (their key in admin.logs); any other shows its id. */
const REASONS: Readonly<Record<string, string>> = {
  rate_limit: 'reason_rate_limit',
};

/** One line for an audit entry's detail; empty when it has none. */
export function formatAuditDetail(detail: Record<string, unknown> | null | undefined, t?: Translate): string {
  if (!detail || Object.keys(detail).length === 0) return '';
  if (detail.reason) {
    const reason = String(detail.reason);
    return Object.hasOwn(REASONS, reason) ? say(t, REASONS[reason]) : reason.replace(/_/g, ' ');
  }
  // A sign-in through a mail account: what let the account in.
  if (detail.method === 'stalwart') {
    if (detail.delegated) return say(t, detail.via === 'group' ? 'detail_delegated_group' : 'detail_delegated_account');
    if (detail.via === 'group') return shorten(say(t, 'detail_admin_group', { group: show(detail.group, t) }));
    return say(t, detail.via === 'account_list' ? 'detail_admin_account' : 'detail_stalwart_admin');
  }
  if (typeof detail.key === 'string') {
    // config.revert logs { key, oldValue }; other entries { key, old, new }.
    if ('oldValue' in detail) return shorten(say(t, 'detail_reverted', { key: detail.key, value: show(detail.oldValue, t) }));
    return shorten(say(t, 'detail_change', { key: detail.key, old: show(detail.old, t), new: show(detail.new, t) }));
  }
  if (Array.isArray(detail.changes)) {
    return shorten(detail.changes.map((c: { key?: unknown }) => String(c?.key)).join(', '));
  }
  if (detail.restrictionCount !== undefined) return say(t, 'detail_restrictions', { count: String(detail.restrictionCount) });
  // plugin.sign-as-installed: the plugins and versions (the entry keeps their code hashes too).
  if (Array.isArray(detail.plugins)) {
    return shorten(detail.plugins.map((p: { id?: unknown; version?: unknown }) => `${String(p?.id)} ${String(p?.version)}`).join(', '));
  }
  // Anything else: its fields as "name: value", not the raw entry.
  return shorten(Object.entries(detail).map(([name, value]) => `${name}: ${show(value, t)}`).join(', '));
}
