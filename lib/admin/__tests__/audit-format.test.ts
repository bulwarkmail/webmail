import { describe, expect, it } from 'vitest';
import { formatAuditDetail } from '../audit-format';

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
    expect(formatAuditDetail({ method: 'stalwart', reason: 'auto_login_disabled', mode: 'password' })).toBe('auto_login_disabled');
  });

  it('writes the fields of any other entry as "name: value"', () => {
    expect(formatAuditDetail({ action: 'created', clientId: 'bulwark-webmail', scopes: ['openid', 'email'] }))
      .toBe('action: created, clientId: bulwark-webmail, scopes: ["openid","email"]');
  });

  it('is empty without a detail', () => {
    expect(formatAuditDetail({})).toBe('');
    expect(formatAuditDetail(undefined)).toBe('');
  });
});
