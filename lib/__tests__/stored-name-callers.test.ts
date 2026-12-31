// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Whatever this server keeps for a person is filed under storedName
 * (lib/auth/stored-name.ts), never under the name a sign-in claims. A file on
 * the server that reads that claim (`accountName`, or the login's `username`)
 * is listed here with what it does with it; a new one fails until somebody
 * has looked. A store keyed by person is never a reason: use storedName.
 */
const CLAIM = /\.accountName\b|\b(?:creds|credentials|context|ctx|login|session|sess)\.username\b/;
const SIGN_IN = /@\/lib\/(?:stalwart\/(?:credentials|auth-context|push-auth-context)|auth\/(?:crypto|policy-address|verify-jmap-auth))'/;

const REVIEWED: Record<string, string> = {
  'app/api/account-archive/route.ts': 'finds the cookie; a password sign-in files under the name it proved, a token under storedName',
  'app/api/devices/route.ts': 'files under storedName; the claimed name only goes back to the device that asked',
  'app/api/plugin-proxy/route.ts': 'storedName decides whose secret; without one, a key nothing is kept under',
  'app/api/plugin-secrets/route.ts': 'storedName decides whose; the claimed name only names the proof cookie of the desktop app',
  'app/api/settings/route.ts': 'finds the cookie the request means; files under storedName',
  'lib/calendar/scheduling-request.ts': 'storedName, unless the sign-in proved the name: the owner is in guests\' links',
  'app/api/plugin-approval-status/route.ts': 'the name shown to the admin beside a request, and whose request may be withdrawn',
  'app/api/account/stalwart/turn-off-two-step/route.ts': 'the login name the typed password is checked with at the mail server',
  'app/api/auth/pair/create/route.ts': 'the login name the typed password is checked with, and the counter of wrong ones',
  'app/api/auth/reauth/sso/complete/route.ts': 'compares the fresh sign-in with the one in the slot',
  'app/api/admin/groups/route.ts': 'shown to the admin only',
  'app/api/admin/auth/route.ts': 'binds the dashboard session to the login in the slot',
  'app/api/admin/oauth/setup/route.ts': 'shown to the admin only',
  'app/api/auth/session/route.ts': 'writes and restores the cookies',
  'app/api/auth/token/route.ts': 'the domain of the maximum session length, when the server reported no address',
  'app/api/push/action/route.ts': 'picks the login of this browser a notification is for',
  'app/api/push/preview/route.ts': 'picks the login of this browser a push is for, and leaves out its own notes',
  'app/api/translate/route.ts': 'a rate limit',
  'app/api/webdav/route.ts': 'the path asked for at the mail server, with the login\'s own credential',
  'app/api/wopi/launch/route.ts': 'the name an office editor shows, and which sign-out ends it',
  'lib/admin/mail-account-admin.ts': 'compares with the login in the slot; who is an admin goes by the server\'s answer',
  'lib/admin/server-device-policy.ts': 'the domain of the device rules, when the server reported no address',
  'lib/admin/server-policy-subject.ts': 'the domain of the organisation\'s rules, when the server reported no address',
  'lib/auth/crypto.ts': 'the cookies themselves',
  'lib/auth/extra-account.ts': 'named in the login grant an extra account\'s server gets',
  'lib/auth/policy-address.ts': 'the domain of the organisation\'s rules, when the server reported no address',
  'lib/auth/stored-name.ts': 'works the name out',
  'lib/auth/verify-jmap-auth.ts': 'checks the claim',
  'lib/impersonation/restore.ts': 'compares with the support session\'s grant',
  'lib/impersonation/support-credential.ts': 'compares with the support session\'s grant',
  'lib/plugin-secrets/app-password.ts': 'the login name of an app password when the server names none',
  'lib/security/held-bodies.ts': 'a memory budget',
  'lib/sender-icon-access.ts': 'a rate limit',
  'lib/stalwart/auth-context.ts': 'the cookies themselves',
  'lib/stalwart/credentials.ts': 'hands the cookie\'s fields on',
  'lib/stalwart/push-auth-context.ts': 'hands the cookie\'s fields on',
  'lib/stalwart/slot-account.ts': 'compares the slot\'s login with the one the page means',
};

describe('files on the server that read the name a sign-in claims', () => {
  it('are the reviewed ones', () => {
    const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'app/api', 'lib'], { encoding: 'utf8' })
      .split('\n').filter((file) => /\.tsx?$/.test(file) && !file.includes('__tests__'));
    const reading = files.filter((file) => {
      const text = readFileSync(file, 'utf8');
      return CLAIM.test(text) && (file.startsWith('app/api/') || SIGN_IN.test(text) || file in REVIEWED);
    });
    expect(reading.sort()).toEqual(Object.keys(REVIEWED).sort());
  });
});
