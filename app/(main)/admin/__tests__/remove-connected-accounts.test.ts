import { describe, expect, it, vi } from 'vitest';

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key, useLocale: () => 'en' }));

import { connectedAccountsNote } from '../_pages/extension-detail';

// The Remove question said connected accounts are deleted, and nothing about
// the app passwords users made on Nextcloud for the plugin, which stayed valid
// there.

describe('the Remove question for a plugin users connect accounts to', () => {
  it('says what stays valid on the other service when the plugin can\'t revoke it', () => {
    const note = connectedAccountsNote({ credentials: { photos: { scope: 'user', label: 'Immich' } } });
    expect(note).toContain('created on Immich for it stay valid there');
    expect(note).toContain('Turning it off instead');
  });

  it('says Bulwark asks the service to revoke them when the plugin says how', () => {
    const note = connectedAccountsNote({ credentials: { nextcloud: { scope: 'user', label: 'Nextcloud', revoke: { method: 'DELETE', path: '/ocs/v2.php/core/apppassword' } } } });
    expect(note).toContain('Bulwark asks Nextcloud to revoke');
    expect(note).toContain("Any it can't reach stay valid on Nextcloud");
  });

  it('adds nothing for a plugin without accounts of users', () => {
    expect(connectedAccountsNote({})).toBe('');
    expect(connectedAccountsNote({ credentials: { key: { scope: 'admin', label: 'API' } } })).toBe('');
  });
});
