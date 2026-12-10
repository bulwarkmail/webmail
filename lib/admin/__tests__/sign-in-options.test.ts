// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// What the admin sign-in page offers, and the rule that keeps a way into the
// dashboard open once the shared admin password is turned off.

const config = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock('../config-manager', () => ({
  configManager: {
    get: (key: string, fallback?: unknown) => (key in config.current ? config.current[key] : fallback),
  },
}));

import { isAdminPasswordLoginOn, isAdminSsoOffered, wayInProblem } from '../sign-in-options';

const MAIL = 'https://mail.example.com';
const OTHER = 'https://other.example.com';

beforeEach(() => {
  config.current = { jmapServerUrl: MAIL };
  vi.stubEnv('JMAP_SERVER_URL', '');
  vi.stubEnv('NEXT_PUBLIC_JMAP_SERVER_URL', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('admin password sign-in', () => {
  it('is on unless turned off', () => {
    expect(isAdminPasswordLoginOn()).toBe(true);
    config.current.adminPasswordLogin = false;
    expect(isAdminPasswordLoginOn()).toBe(false);
  });

  it('is back on with ADMIN_PASSWORD_LOGIN=true, whatever the dashboard says', () => {
    config.current.adminPasswordLogin = false;
    vi.stubEnv('ADMIN_PASSWORD_LOGIN', 'true');
    expect(isAdminPasswordLoginOn()).toBe(true);
  });
});

describe('"Sign in with SSO" on the admin sign-in page', () => {
  it('is offered for the configured server while OAuth is on', () => {
    expect(isAdminSsoOffered('auto')).toBe(false);
    config.current.oauthEnabled = true;
    expect(isAdminSsoOffered('auto')).toBe(true);
  });

  it('is not offered when mail accounts need the password anyway, or count for nothing', () => {
    config.current.oauthEnabled = true;
    expect(isAdminSsoOffered('password')).toBe(false);
    expect(isAdminSsoOffered('off')).toBe(false);
  });

  it('is not offered while users may sign in to servers they type', () => {
    config.current.oauthEnabled = true;
    config.current.allowCustomJmapEndpoint = true;
    expect(isAdminSsoOffered('auto')).toBe(false);
  });

  it('is offered for a listed server with its own button only when that server can make someone an admin', () => {
    const entry = { id: 'other', label: 'Other', url: OTHER, oauth: { clientId: 'webmail', buttonLabel: 'Sign in with Other' } };
    config.current.jmapServers = [entry];
    expect(isAdminSsoOffered('auto')).toBe(false);

    config.current.jmapServers = [{ ...entry, adminAccess: true }];
    expect(isAdminSsoOffered('auto')).toBe(true);

    config.current.jmapServers = [entry];
    config.current.adminAccounts = [{ serverUrl: OTHER, account: 'alice@example.com' }];
    expect(isAdminSsoOffered('auto')).toBe(true);
  });

  it('is not offered for a server that is only an extra account', () => {
    config.current.jmapServers = [{ id: 'other', label: 'Other', url: OTHER, adminAccess: true, extraAccountOnly: true, oauth: { clientId: 'webmail', buttonLabel: 'Other' } }];
    expect(isAdminSsoOffered('auto')).toBe(false);
  });
});

describe('keeping a way into the dashboard', () => {
  const safe = { passwordLogin: false, mode: 'auto', customEndpoints: false, turningOff: true, byMailAccount: true };

  it('lets a session a mail account opened turn the password off', () => {
    expect(wayInProblem(safe)).toBeNull();
  });

  it('does not let a session the password opened turn it off', () => {
    expect(wayInProblem({ ...safe, byMailAccount: false })).toMatch(/Sign in to the dashboard with your mail account first/);
  });

  it('does not turn it off while mail accounts cannot open the dashboard', () => {
    expect(wayInProblem({ ...safe, mode: 'password' })).toMatch(/Set Stalwart admin accounts to Automatic first/);
    expect(wayInProblem({ ...safe, mode: 'off' })).toMatch(/Set Stalwart admin accounts to Automatic first/);
    expect(wayInProblem({ ...safe, customEndpoints: true })).toMatch(/Turn off custom JMAP endpoints first/);
  });

  it('does not close the mail accounts\' way in while the password is off', () => {
    const later = { ...safe, turningOff: false, byMailAccount: false };
    expect(wayInProblem(later)).toBeNull();
    expect(wayInProblem({ ...later, mode: 'off' })).toMatch(/Turn it back on before changing this/);
    expect(wayInProblem({ ...later, customEndpoints: true })).toMatch(/Turn it back on before changing this/);
  });

  it('has nothing to say while the password is on', () => {
    expect(wayInProblem({ passwordLogin: true, mode: 'off', customEndpoints: true, turningOff: false, byMailAccount: false })).toBeNull();
    expect(wayInProblem({ passwordLogin: undefined, mode: 'password', customEndpoints: false, turningOff: false, byMailAccount: false })).toBeNull();
  });

  it('has nothing to say when the environment forces the password on', () => {
    vi.stubEnv('ADMIN_PASSWORD_LOGIN', 'true');
    expect(wayInProblem({ ...safe, mode: 'off', byMailAccount: false })).toBeNull();
  });
});
