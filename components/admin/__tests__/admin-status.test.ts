import { describe, expect, it } from 'vitest';
import { createTranslator } from 'use-intl/core';
import en from '@/locales/en/common.json';
import {
  adminAttention,
  adminLandingPage,
  adminPageStates,
  licenceAttention,
  type AdminStatusData,
} from '../admin-status';
import type { InstalledLicenseView, LicenseAdminStatus } from '@/lib/license/types';
import type { UpdateSeverity, UpdateStatus } from '@/lib/version-check/types';

type T = (key: string, values?: Record<string, string | number>) => string;
const t = createTranslator({ locale: 'en', messages: en, namespace: 'admin.shell' }) as unknown as T;
const tCommon = createTranslator({ locale: 'en', messages: en, namespace: 'admin.common' }) as unknown as T;

type Attention = Pick<LicenseAdminStatus, 'license' | 'users' | 'sync'>;

function licence(over: Partial<InstalledLicenseView> = {}): InstalledLicenseView {
  return {
    v: 1, id: 'lic_Abcdef0123456789', customer: 'Example GmbH', plan: 'standard', seats: 250,
    hosts: [], entitlements: ['advisories', 'support'],
    issuedAt: '2026-12-01T00:00:00.000Z', validFrom: '2026-12-01T00:00:00.000Z', validUntil: '2027-12-15T00:00:00.000Z',
    validity: 'active', daysLeft: 200, testKey: false, hostCovered: true, cancelled: false, renews: false,
    ...over,
  };
}

function state(over: { license?: InstalledLicenseView | null; over?: number; sync?: Partial<Attention['sync']> } = {}): Attention {
  return {
    license: over.license === undefined ? licence() : over.license,
    users: { total: 240 + (over.over ?? 0), active7d: 100, seats: 250, over: over.over ?? 0 },
    sync: {
      enabled: true, source: 'file', setting: 'on', lastSyncAt: '2026-12-06T08:00:00.000Z', lastSyncOk: true,
      lastSyncError: null, nextScheduledAt: null, ...over.sync,
    },
  };
}

describe('licenceAttention (Licence entry and page)', () => {
  it('says nothing without a licence, before it loaded, and while all is well', () => {
    expect(licenceAttention(null, t)).toBeNull();
    expect(licenceAttention(state({ license: null, over: 13 }), t)).toBeNull();
    expect(licenceAttention(state(), t)).toBeNull();
    expect(licenceAttention(state({ license: licence({ daysLeft: 31 }) }), t)).toBeNull();
  });

  it('names an expired licence and says nothing is switched off', () => {
    expect(licenceAttention(state({ license: licence({ validity: 'expired', daysLeft: -3 }) }), t))
      .toBe('Licence: expired. Nothing is switched off.');
  });

  it('names a licence that ends within 30 days', () => {
    expect(licenceAttention(state({ license: licence({ daysLeft: 30 }) }), t)).toBe('Licence: ends in 30 days. Nothing is switched off.');
    expect(licenceAttention(state({ license: licence({ daysLeft: 1 }) }), t)).toBe('Licence: ends in 1 day. Nothing is switched off.');
  });

  it('says nothing about the end of a licence that renews by itself, as one paid monthly does all month', () => {
    expect(licenceAttention(state({ license: licence({ daysLeft: 20, renews: true }) }), t)).toBeNull();
    // Once it did run out, it is said whatever the last sync promised.
    expect(licenceAttention(state({ license: licence({ validity: 'expired', daysLeft: -1, renews: true }) }), t))
      .toBe('Licence: expired. Nothing is switched off.');
  });

  it('names more users than licensed', () => {
    expect(licenceAttention(state({ over: 13 }), t)).toBe('Licence: 13 users more than licensed. Nothing is switched off.');
    expect(licenceAttention(state({ over: 1 }), t)).toBe('Licence: 1 user more than licensed. Nothing is switched off.');
  });

  it('names a failed sync, unless the sync was switched off since', () => {
    expect(licenceAttention(state({ sync: { lastSyncOk: false, lastSyncError: 'fetch failed' } }), t))
      .toBe('Licence: the last sync failed. Nothing is switched off.');
    expect(licenceAttention(state({ sync: { lastSyncOk: false, enabled: false, setting: 'off' } }), t)).toBeNull();
    expect(licenceAttention(state({ sync: { lastSyncOk: null, lastSyncAt: null } }), t)).toBeNull();
  });

  it('puts several reasons on one line', () => {
    expect(licenceAttention(state({ license: licence({ validity: 'expired', daysLeft: -3 }), over: 13, sync: { lastSyncOk: false } }), t))
      .toBe('Licence: expired, 13 users more than licensed, the last sync failed. Nothing is switched off.');
  });
});

function update(current: string, latest: string | null, updateAvailable: boolean, severity: UpdateSeverity): UpdateStatus {
  return { schema: 1, current, latest, updateAvailable, severity, url: null, advisory: null, checkedAt: '2026-11-03T01:35:19.076Z' };
}

/** A working install: a JMAP server, a session secret, nothing waiting. */
function status(over: Partial<AdminStatusData> & { config?: AdminStatusData['config'] } = {}): AdminStatusData {
  return {
    config: {
      jmapServerUrl: { value: 'https://mail.example.com/', source: 'admin' },
      sessionSecret: { hasValue: true, source: 'env' },
      oauthEnabled: { value: false, source: 'default' },
    },
    scopes: 0,
    pluginsOn: true,
    plugins: 2,
    pendingApprovals: 0,
    themes: 7,
    licence: { ...state({ license: null }), invalid: false },
    telemetryOn: false,
    ...over,
  };
}

const withConfig = (config: Record<string, { value?: unknown; source?: string; hasValue?: boolean }>) =>
  status({ config: { ...status().config, ...config } });

describe('sidebar states', () => {
  it('names the JMAP server host, the sign-in method and the counts', () => {
    const states = adminPageStates(status(), null, t, tCommon);
    expect(states.settings).toEqual({ text: 'mail.example.com', tone: 'muted' });
    expect(states.auth).toEqual({ text: 'Password', tone: 'muted' });
    expect(states.organisation).toEqual({ text: 'None', tone: 'muted' });
    expect(states.plugins).toEqual({ text: '2', tone: 'muted' });
    expect(states.themes).toEqual({ text: '7', tone: 'muted' });
    expect(states.license).toEqual({ text: 'None', tone: 'muted' });
    expect(states.telemetry).toEqual({ text: 'Off', tone: 'muted' });
    expect(states.branding).toBeUndefined();
  });

  it('warns on Server when nobody can sign in, and not when the login page asks for a server', () => {
    const unset = withConfig({ jmapServerUrl: { value: '', source: 'default' } });
    expect(adminPageStates(unset, null, t, tCommon).settings).toEqual({ text: 'Not set', tone: 'warning' });
    const custom = withConfig({ jmapServerUrl: { value: '', source: 'default' }, allowCustomJmapEndpoint: { value: true, source: 'admin' } });
    expect(adminPageStates(custom, null, t, tCommon).settings).toEqual({ text: 'Not set', tone: 'muted' });
    const list = withConfig({ jmapServerUrl: { value: '', source: 'default' }, jmapServers: { value: [{ id: 'a' }, { id: 'b' }], source: 'admin' } });
    expect(adminPageStates(list, null, t, tCommon).settings).toEqual({ text: '2 servers', tone: 'muted' });
  });

  it('says OAuth when it is on, and warns on Authentication without a session secret', () => {
    expect(adminPageStates(withConfig({ oauthEnabled: { value: true, source: 'admin' } }), null, t, tCommon).auth?.text).toBe('OAuth');
    expect(adminPageStates(withConfig({ sessionSecret: { hasValue: false, source: 'default' } }), null, t, tCommon).auth)
      .toEqual({ text: 'Password', tone: 'warning' });
  });

  it('puts plugins waiting for approval first, then plugins being off for users', () => {
    expect(adminPageStates(status({ pendingApprovals: 3 }), null, t, tCommon).plugins).toEqual({ text: '3 waiting', tone: 'warning' });
    expect(adminPageStates(status({ pluginsOn: false }), null, t, tCommon).plugins).toEqual({ text: 'Off', tone: 'warning' });
    // Off with nothing installed is just the default.
    expect(adminPageStates(status({ pluginsOn: false, plugins: 0 }), null, t, tCommon).plugins).toEqual({ text: 'Off', tone: 'muted' });
  });

  it('counts domains and groups, and says when telemetry is on', () => {
    const states = adminPageStates(status({ scopes: 3, telemetryOn: true }), null, t, tCommon);
    expect(states.organisation?.text).toBe('3');
    expect(states.telemetry?.text).toBe('On');
  });

  it('shows the licence plan, and warns when it ends or ended', () => {
    const plan = (l: InstalledLicenseView) => adminPageStates(status({ licence: { ...state({ license: l }), invalid: false } }), null, t, tCommon).license;
    expect(plan(licence())).toEqual({ text: 'Standard', tone: 'muted' });
    expect(plan(licence({ daysLeft: 12 }))).toEqual({ text: '12 days left', tone: 'warning' });
    expect(plan(licence({ daysLeft: 12, renews: true }))).toEqual({ text: 'Standard', tone: 'muted' });
    expect(plan(licence({ validity: 'expired', daysLeft: -2 }))).toEqual({ text: 'Expired', tone: 'warning' });
    expect(adminPageStates(status({ licence: { ...state({ license: null }), invalid: true } }), null, t, tCommon).license)
      .toEqual({ text: 'Invalid', tone: 'warning' });
  });

  it('leaves out what could not be read', () => {
    const states = adminPageStates(status({ config: null, scopes: null, pluginsOn: null, plugins: null, themes: null, licence: null, telemetryOn: null }), null, t, tCommon);
    expect(states).toEqual({});
    expect(adminPageStates(null, null, t, tCommon)).toEqual({});
  });
});

describe('the Updates state', () => {
  const version = (u: UpdateStatus | null) => adminPageStates(status(), u, t, tCommon).version;

  it('does not offer an older version while the server has not seen the new release, or the last stable one to a beta', () => {
    expect(version(update('1.20.0', '1.19.1', false, 'none'))).toEqual({ text: 'Up to date', tone: 'muted' });
    expect(version(update('1.21.0-beta.1', '1.20.0', false, 'none'))).toEqual({ text: 'Up to date', tone: 'muted' });
  });

  it('offers a newer version, in red for security updates and deprecated versions', () => {
    expect(version(update('1.19.1', '1.20.0', true, 'normal'))).toEqual({ text: 'v1.20.0 available', tone: 'warning' });
    expect(version(update('1.19.1', '1.20.0', true, 'security'))?.tone).toBe('danger');
    expect(version(update('1.0.0', '1.20.0', true, 'deprecated'))?.tone).toBe('danger');
  });

  it('claims nothing for a version the server does not know, or before the check answered', () => {
    expect(version(update('9.9.9-fork', '1.20.0', false, 'unknown'))).toBeUndefined();
    expect(version(null)).toBeUndefined();
  });
});

describe('what needs the admin', () => {
  it('is nothing on a working install', () => {
    expect(adminAttention(status(), t)).toEqual([]);
    expect(adminAttention(null, t)).toEqual([]);
  });

  it('says why nobody can sign in and how to fix it, on the Server page', () => {
    expect(adminAttention(withConfig({ jmapServerUrl: { value: '  ', source: 'admin' } }), t)).toEqual([{
      page: 'settings',
      title: 'Nobody can sign in yet',
      body: 'Enter the JMAP server URL below. It is the address of your Stalwart or other JMAP server.',
    }]);
  });

  it('puts the session secret and an admin password left in the environment on Authentication', () => {
    const list = adminAttention(withConfig({
      sessionSecret: { hasValue: false, source: 'default' },
      adminPassword: { value: 'set', source: 'env' },
    }), t);
    expect(list.map((a) => [a.page, a.body])).toEqual([
      ['auth', en.admin.shell.attention_session_secret],
      ['auth', en.admin.shell.attention_admin_password],
    ]);
  });

  it('puts a Node.js with a security hole on Updates, and marks the entry', () => {
    const data = status({ unsafeNode: '26.13.1' });
    const [notice] = adminAttention(data, t);
    expect(notice.page).toBe('version');
    expect(notice.body).toContain('Node.js 26.13.1');
    expect(notice.body).toContain('26.15.1 or later');
    expect(adminPageStates(data, update('1.25.0', null, false, 'none'), t, tCommon).version).toEqual({ text: 'Node.js 26.13.1', tone: 'danger' });
    expect(adminPageStates(data, update('1.0.0', '1.20.0', true, 'security'), t, tCommon).version?.text).toBe('v1.20.0 available');
    expect(adminLandingPage(data, null, t)).toBe('version');
    expect(adminAttention(status({ unsafeNode: null }), t)).toEqual([]);
  });

  it('says on Updates that an update left the old compiled code in place', () => {
    const [notice] = adminAttention(status({ mixedBuild: { running: '1.25.2', installed: '1.26.2' } }), t);
    expect(notice.page).toBe('version');
    expect(notice.body).toContain('still runs 1.25.2');
    expect(notice.body).toContain('files of 1.26.2');
  });

  it('puts a licence problem on the Licence page', () => {
    expect(adminAttention(status({ licence: { ...state({ over: 13 }), invalid: false } }), t))
      .toEqual([{ page: 'license', body: 'Licence: 13 users more than licensed. Nothing is switched off.' }]);
  });
});

describe('where /admin opens', () => {
  it('opens the first page when nothing needs the admin', () => {
    expect(adminLandingPage(status(), null, t)).toBe('settings');
    expect(adminLandingPage(null, null, t)).toBe('settings');
  });

  it('opens the first page that needs the admin, in sidebar order', () => {
    expect(adminLandingPage(status({ licence: { ...state({ over: 2 }), invalid: false } }), null, t)).toBe('license');
    expect(adminLandingPage(withConfig({ sessionSecret: { hasValue: false } }), null, t)).toBe('auth');
    const both = status({
      config: { ...status().config, jmapServerUrl: { value: '' }, sessionSecret: { hasValue: false } },
      licence: { ...state({ over: 2 }), invalid: false },
    });
    expect(adminLandingPage(both, null, t)).toBe('settings');
  });

  it('opens Plugins for waiting approvals and Updates for an important update', () => {
    expect(adminLandingPage(status({ pendingApprovals: 1 }), null, t)).toBe('plugins');
    expect(adminLandingPage(status(), update('1.0.0', '1.20.0', true, 'security'), t)).toBe('version');
    expect(adminLandingPage(status(), update('1.19.0', '1.20.0', true, 'normal'), t)).toBe('settings');
  });
});
