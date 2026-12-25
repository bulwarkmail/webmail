import { describe, expect, it } from 'vitest';
import { createTranslator } from 'use-intl/core';
import en from '@/locales/en/common.json';
import de from '@/locales/de/common.json';
import {
  AUDIT_ACTION_LABELS, AUDIT_WORDS, auditActionKey, auditActionLabel, formatAuditActor, formatAuditDetail, type Translate,
} from '../audit-format';
import { UPDATER_ACTIONS } from '@/lib/updater/types';

const tEn = createTranslator({ locale: 'en', messages: en, namespace: 'admin.logs' }) as unknown as Translate;
const tDe = createTranslator({ locale: 'de', messages: de, namespace: 'admin.logs' }) as unknown as Translate;

describe('formatAuditDetail', () => {
  it('names what a reverted setting was, not "undefined → undefined"', () => {
    expect(formatAuditDetail({ key: 'appName', oldValue: 'Webmail' })).toBe('appName: reverted from Webmail');
  });

  it('writes object values out, not [object Object]', () => {
    expect(formatAuditDetail({ key: 'domainBranding', old: [{ host: 'a' }], new: [] }))
      .toBe('domainBranding: [{"host":"a"}] → []');
  });

  it('lists the keys of a config update', () => {
    expect(formatAuditDetail({ changes: [{ key: 'a' }, { key: 'b' }] })).toBe('a, b');
  });

  it('marks text it cut off', () => {
    const line = formatAuditDetail({ id: 'x'.repeat(200) });
    expect(line.endsWith('…')).toBe(true);
    expect(line.length).toBe(101);
  });

  it('says what let a mail account in, not the raw entry', () => {
    expect(formatAuditDetail({ method: 'stalwart' })).toBe('Stalwart admin');
    expect(formatAuditDetail({ method: 'stalwart', via: 'account_list' })).toBe('Admin account');
    expect(formatAuditDetail({ method: 'stalwart', via: 'group', group: 'mail-admins' })).toBe('Admin group mail-admins');
    // A refused one still gives its reason.
    expect(formatAuditDetail({ method: 'stalwart', reason: 'auto_login_disabled', mode: 'password' })).toBe('auto login disabled');
  });

  it('writes the fields of any other entry as "name: value"', () => {
    expect(formatAuditDetail({ action: 'created', clientId: 'bulwark-webmail', scopes: ['openid', 'email'] }))
      .toBe('action: created, clientId: bulwark-webmail, scopes: ["openid","email"]');
  });

  it('names the plugins signed as installed, with their versions, not the hashes', () => {
    expect(formatAuditDetail({ plugins: [{ id: 'notes', version: '1.2.0', bundleHash: 'a'.repeat(64) }, { id: 'vault', version: '2.0.0', bundleHash: 'b'.repeat(64) }] }))
      .toBe('notes 1.2.0, vault 2.0.0');
    expect(auditActionLabel('plugin.sign-as-installed')).toBe('Plugins signed as installed');
  });

  it('is empty without a detail', () => {
    expect(formatAuditDetail({})).toBe('');
    expect(formatAuditDetail(undefined)).toBe('');
  });
});

describe('auditActionLabel', () => {
  it('names an action in words, not by its id', () => {
    expect(auditActionLabel('admin.login')).toBe('Signed in');
    expect(auditActionLabel('admin.login_blocked')).toBe('Sign-in blocked');
  });

  it('names what the updater page asks for', () => {
    for (const action of ['settings', ...UPDATER_ACTIONS]) expect(AUDIT_ACTION_LABELS).toHaveProperty([`updater.${action}`]);
  });

  it('keeps the id of an action it does not know', () => {
    expect(auditActionLabel('something.new')).toBe('something.new');
  });

  it('says whether a plugin approval approved or denied; the filter names both', () => {
    expect(auditActionLabel('plugin.approval', undefined, { pluginId: 'p', decision: 'approved' })).toBe('Plugin approved');
    expect(auditActionLabel('plugin.approval', undefined, { pluginId: 'p', decision: 'denied' })).toBe('Plugin denied');
    expect(auditActionLabel('plugin.approval')).toBe('Plugin approved or denied');
    expect(auditActionLabel('plugin.approval', tDe, { decision: 'denied' })).toBe('Plugin abgelehnt');
  });

  it('writes the reason of a blocked sign-in in words', () => {
    expect(formatAuditDetail({ reason: 'rate_limit' })).toBe('too many attempts');
  });
});

describe('audit words from the catalog', () => {
  it('has every action under its own key, in the same English', () => {
    const keys = Object.keys(AUDIT_ACTION_LABELS).map(auditActionKey);
    expect(new Set(keys).size).toBe(keys.length);
    for (const [action, label] of Object.entries(AUDIT_ACTION_LABELS)) expect(auditActionLabel(action, tEn)).toBe(label);
  });

  it('writes the same English with the catalog as without it', () => {
    const logs = (en.admin as unknown as Record<string, Record<string, string>>).logs;
    for (const [key, english] of Object.entries(AUDIT_WORDS)) expect(logs[key]).toBe(english);
    const details = [
      { reason: 'rate_limit' }, { method: 'stalwart', delegated: true, via: 'group' }, { method: 'stalwart', via: 'group', group: 'mail-admins' },
      { key: 'appName', oldValue: 'Webmail' }, { key: 'k', old: undefined, new: 2 }, { restrictionCount: 3 },
    ];
    for (const detail of details) expect(formatAuditDetail(detail, tEn)).toBe(formatAuditDetail(detail));
    for (const actor of [{ via: 'password' as const }, { via: 'password' as const, delegated: true }, { via: 'password' as const, delegated: true, name: 'alice@example.com' }]) {
      expect(formatAuditActor(actor, tEn)).toBe(formatAuditActor(actor));
    }
  });

  it('names actions and details in the admin language, ids stay ids', () => {
    expect(auditActionLabel('admin.login', tDe)).toBe('Angemeldet');
    expect(auditActionLabel('something.new', tDe)).toBe('something.new');
    expect(formatAuditDetail({ reason: 'rate_limit' }, tDe)).toBe('zu viele Versuche');
    expect(formatAuditDetail({ reason: 'auto_login_disabled' }, tDe)).toBe('auto login disabled');
    expect(formatAuditDetail({ key: 'appName', oldValue: 'Webmail' }, tDe)).toBe('appName: zurückgesetzt von Webmail');
    expect(formatAuditActor({ via: 'password' }, tDe)).toBe('Admin-Passwort');
  });
});
