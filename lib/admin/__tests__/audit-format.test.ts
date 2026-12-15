import { describe, expect, it } from 'vitest';
import { auditActionLabel, formatAuditDetail } from '../audit-format';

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

  it('keeps the id of an action it does not know', () => {
    expect(auditActionLabel('something.new')).toBe('something.new');
  });

  it('writes the reason of a blocked sign-in in words', () => {
    expect(formatAuditDetail({ reason: 'rate_limit' })).toBe('too many attempts');
  });
});
