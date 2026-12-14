import { describe, expect, it } from 'vitest';
import { Archive, FilePen, Inbox, Send, ShieldAlert, Star, Trash2, Users } from '@/components/icons';
import { mailboxRoleIcon, standardRoleIcon } from '../mailbox-role-icon';

describe('mailboxRoleIcon', () => {
  it('gives the folder list icon of each role, and null without one', () => {
    expect(mailboxRoleIcon('inbox')).toBe(Inbox);
    expect(mailboxRoleIcon('drafts')).toBe(FilePen);
    expect(mailboxRoleIcon('trash')).toBe(Trash2);
    expect(mailboxRoleIcon('junk')).toBe(ShieldAlert);
    expect(mailboxRoleIcon('shared')).toBe(Users);
    expect(mailboxRoleIcon('flagged')).toBe(Star);
    expect(mailboxRoleIcon(undefined)).toBeNull();
    expect(mailboxRoleIcon('custom')).toBeNull();
    expect(mailboxRoleIcon('toString')).toBeNull();
  });
});

describe('standardRoleIcon', () => {
  it('knows only the roles every account has', () => {
    expect(standardRoleIcon('sent')).toBe(Send);
    expect(standardRoleIcon('archive')).toBe(Archive);
    expect(standardRoleIcon('shared')).toBeNull();
    expect(standardRoleIcon(null)).toBeNull();
  });
});
