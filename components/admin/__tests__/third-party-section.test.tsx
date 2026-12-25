import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTranslator } from 'use-intl/core';
import en from '@/locales/en/common.json';
import { listReachableHosts } from '@/lib/admin/reachable-hosts';
import { OUTGOING_HOSTS } from '@/lib/admin/outgoing-hosts-registry';
import type { OrgPolicyDraft } from '@/components/admin/org/use-org-policy-draft';
import type { SettingsPolicy } from '@/lib/admin/types';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => {
  const { createTranslator } = await import('use-intl/core');
  const messages = (await import('@/locales/en/common.json')).default;
  return {
    useTranslations: (namespace?: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }),
    useLocale: () => 'en',
    useFormatter: () => ({ dateTime: (d: Date | string) => String(d), relativeTime: (d: Date | string) => String(d), number: (n: number) => String(n) }),
  };
});

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', async (orig) => ({
  ...(await orig<typeof import('@/lib/browser-navigation')>()),
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}));

const { ThirdPartySection, BUILT_IN_TEXT, REACHABLE_KEYS, builtInWords, reachableWords } = await import('@/components/admin/org/sections/third-party-section');

const setMessage = vi.fn();
const draft = { setMessage } as unknown as OrgPolicyDraft;

function state(overrides: Record<string, unknown> = {}) {
  return {
    noThirdPartyTraffic: false,
    source: 'default',
    readOnly: false,
    envLocked: false,
    builtIn: OUTGOING_HOSTS,
    reachable: [{ kind: 'JMAP server', host: 'mail.corp.example', setIn: 'JMAP_SERVER_URL', side: 'both' }],
    networkPlugins: [],
    ...overrides,
  };
}

function switchOf() {
  return within(screen.getByTestId('third-party-switch')).getByRole('switch');
}

beforeEach(() => {
  apiFetch.mockReset();
  setMessage.mockReset();
});

describe('ThirdPartySection', () => {
  it('saves the switch as config through /api/admin/config', async () => {
    let current = state();
    apiFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/admin/config' && init?.method === 'PATCH') {
        current = state({ noThirdPartyTraffic: true, source: 'admin' });
        return Response.json({ ok: true });
      }
      return Response.json(current);
    });
    render(<ThirdPartySection draft={draft} />);
    await waitFor(() => expect(switchOf()).toHaveAttribute('aria-checked', 'false'));
    expect(screen.getByTestId('third-party-scope-note').textContent).toMatch(/whole server, not per domain or group/);
    expect(screen.getByTestId('third-party-reachable').textContent).toContain('mail.corp.example');

    await act(async () => { fireEvent.click(switchOf()); });
    expect(apiFetch).toHaveBeenCalledWith('/api/admin/config', expect.objectContaining({
      method: 'PATCH', body: JSON.stringify({ noThirdPartyTraffic: true }),
    }));
    await waitFor(() => expect(switchOf()).toHaveAttribute('aria-checked', 'true'));
    expect(screen.getByText('config.json')).toBeInTheDocument();
    // No relay of their own: push needs one now.
    expect(screen.getByText(/Push notifications now need a relay you run yourself/)).toBeInTheDocument();
  });

  it('is read-only when the environment sets it', async () => {
    apiFetch.mockImplementation(async () => Response.json(state({ noThirdPartyTraffic: true, source: 'env', envLocked: true })));
    render(<ThirdPartySection draft={draft} />);
    await waitFor(() => expect(switchOf()).toBeDisabled());
    expect(screen.getByText('NO_THIRD_PARTY_TRAFFIC')).toBeInTheDocument();
    expect(screen.getByText(/Set by NO_THIRD_PARTY_TRAFFIC in the environment/)).toBeInTheDocument();
  });

  it('is read-only on a read-only config', async () => {
    apiFetch.mockImplementation(async () => Response.json(state({ readOnly: true })));
    render(<ThirdPartySection draft={draft} />);
    await waitFor(() => expect(switchOf()).toBeDisabled());
    expect(screen.getByText(/The configuration is read-only/)).toBeInTheDocument();
  });
});

describe('listReachableHosts', () => {
  it('lists the hosts the deployment configured and leaves the built-in ones out', () => {
    const config: Record<string, unknown> = {
      jmapServerUrl: 'https://mail.corp.example',
      jmapServers: [{ id: 'b', label: 'Branch', url: 'https://jmap.branch.example', oauth: { issuerUrl: 'https://sso.corp.example' } }],
      oauthEnabled: false,
      oauthIssuerUrl: 'https://ignored.example',
      extensionDirectoryUrl: 'https://extensions.bulwarkmail.org',
      wopiClientUrl: 'https://office.corp.example',
      loginLogoLightUrl: '/branding/Bulwark_Logo_Color.svg',
      appLogoLightUrl: 'https://cdn.corp.example/logo.svg',
    };
    const hosts = listReachableHosts({
      get: (key) => config[key],
      policy: {
        pushRelays: [{ label: 'Own', url: 'https://push.corp.example' }, { label: 'Built-in', url: 'https://notifications.relay.bulwarkmail.org' }],
        pushRelayUrl: '',
        defaultSidebarApps: [{ id: 'w', name: 'Wiki', url: 'https://wiki.corp.example', icon: 'Globe', openMode: 'inline', showOnMobile: true }],
      },
      env: { LIBRETRANSLATE_URL: 'https://translate.corp.example' },
    });
    expect(hosts.map((h) => `${h.kind}: ${h.host}`)).toEqual([
      'JMAP server: mail.corp.example',
      'JMAP server: jmap.branch.example',
      'OAuth issuer: sso.corp.example',
      'Push relay: push.corp.example',
      'Sidebar app: wiki.corp.example',
      'Document editor (WOPI): office.corp.example',
      'Translation (LibreTranslate): translate.corp.example',
      'Branding image: cdn.corp.example',
      'Sidebar apps users add: any address your users enter',
      'Calendar subscriptions: any address your users enter',
    ]);
  });

  it('names the relay browsers were built with, flags a different one in the environment, and lists what users enter', () => {
    const hosts = listReachableHosts({
      get: (key) => ({ allowCustomJmapEndpoint: true } as Record<string, unknown>)[key],
      policy: { pushRelays: [], pushRelayUrl: '', defaultSidebarApps: [], features: { calendarEnabled: false, sidebarAppsEnabled: false } },
      env: { NEXT_PUBLIC_PUSH_RELAY_URL: 'https://push.runtime.example' },
      buildRelayUrl: 'https://push.build.example',
    });
    expect(hosts.map((h) => [h.host, h.setIn, !!h.note])).toEqual([
      ['push.build.example', 'NEXT_PUBLIC_PUSH_RELAY_URL (build)', false],
      ['push.runtime.example', 'NEXT_PUBLIC_PUSH_RELAY_URL (environment)', true],
      ['any address your users enter', 'ALLOW_CUSTOM_JMAP_ENDPOINT', true],
    ]);
  });

  it('lists the favicon upstream the admin configured and leaves the built-in DuckDuckGo out', () => {
    const policy = { pushRelays: [], pushRelayUrl: '', defaultSidebarApps: [] };
    const hosts = listReachableHosts({
      get: () => undefined,
      policy,
      env: { FAVICON_UPSTREAM_URL: 'https://icons.corp.example/icon/?url=https://{domain}' },
    });
    expect(hosts).toContainEqual({
      kind: 'Sender icons', host: 'icons.corp.example', origin: 'https://icons.corp.example', setIn: 'FAVICON_UPSTREAM_URL', side: 'server',
    });
    for (const value of [undefined, '', 'https://icons.duckduckgo.com/ip3/{domain}.ico', 'https://{domain}.icons.corp.example/icon', 'ftp://icons.corp.example/{domain}']) {
      const none = listReachableHosts({ get: () => undefined, policy, env: { FAVICON_UPSTREAM_URL: value } });
      expect(none.filter((h) => h.kind === 'Sender icons')).toEqual([]);
    }
  });
});

// The page words the registry and the reachable list from the catalog
// (admin.org.third_party); the server and its checks keep them in English.
describe('third-party texts in the catalog', () => {
  type T = (key: string, values?: Record<string, string | number>) => string;
  const t = createTranslator({ locale: 'en', messages: en, namespace: 'admin.org.third_party' }) as unknown as T;

  it('words every built-in host as the registry does', () => {
    expect(Object.keys(BUILT_IN_TEXT).sort()).toEqual(OUTGOING_HOSTS.map((h) => h.id).sort());
    for (const host of OUTGOING_HOSTS) {
      for (const field of ['host', 'usedBy', 'off', 'inMode'] as const) expect(builtInWords(t, host, field)).toBe(host[field]);
    }
  });

  it('words every kind of reachable line, and leaves only names, hosts and variables as they are', () => {
    const config: Record<string, unknown> = {
      jmapServerUrl: 'https://mail.corp.example',
      jmapInternalServerUrl: 'http://mail.internal.example:8080',
      jmapServers: [{ id: 'b', label: 'Branch', url: 'https://jmap.branch.example', internalUrl: 'http://jmap.branch.internal.example', oauth: { issuerUrl: 'https://sso.branch.example' } }],
      oauthEnabled: true,
      oauthIssuerUrl: 'https://sso.corp.example',
      oauthAuthorizeUrl: 'https://login.corp.example/authorize',
      extensionDirectoryUrl: 'https://extensions.corp.example',
      wopiClientUrl: 'https://office.corp.example',
      errorReportingDsn: 'https://key@errors.corp.example/3',
      appLogoLightUrl: 'https://cdn.corp.example/logo.svg',
      allowCustomJmapEndpoint: true,
    };
    const app = (id: string, name: string, url: string) => ({ id, name, url, icon: 'Globe', openMode: 'inline', showOnMobile: true });
    const policy = {
      pushRelays: [{ label: 'Own', url: 'https://push.corp.example' }],
      pushRelayUrl: '',
      defaultSidebarApps: [app('w', 'Wiki', 'https://wiki.corp.example')],
      organisation: { calendars: { feeds: [{ id: 'hol', name: 'Holidays', url: 'https://cal.corp.example/h.ics' }], freeBusyGroup: '' } },
      scopes: [{ id: 'sales', label: 'Sales', match: { groups: ['sales@corp.example'] }, policy: { defaultSidebarApps: [app('crm', 'CRM', 'https://crm.corp.example')] } }],
      features: {},
    } as unknown as SettingsPolicy;
    const hosts = listReachableHosts({
      get: (key) => config[key],
      policy,
      env: { LIBRETRANSLATE_URL: 'https://translate.corp.example', FAVICON_UPSTREAM_URL: 'https://icons.corp.example/icon/?url=https://{domain}', NEXT_PUBLIC_PUSH_RELAY_URL: 'https://push.runtime.example', OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otel.corp.example' },
      buildRelayUrl: 'https://push.build.example',
      plugins: [{ name: 'Link check', origins: ['https://links.corp.example'] }],
    });

    // The list holds every kind the catalog words, a plugin's server too.
    const kinds = new Set(hosts.map((h) => h.kind));
    for (const [english, key] of Object.entries(REACHABLE_KEYS)) if (key.startsWith('kind_')) expect(kinds.has(english), english).toBe(true);
    expect(kinds.has('Plugin Link check')).toBe(true);

    const variable = /^[A-Za-z][A-Za-z0-9_]*( \([^)]*\))?$/;
    for (const h of hosts) {
      expect(reachableWords(t, h)).toEqual({ kind: h.kind, host: h.host, setIn: h.setIn, ...(h.note ? { note: h.note } : {}) });
      expect(h.names?.plugin !== undefined || h.kind in REACHABLE_KEYS, h.kind).toBe(true);
      expect(h.origin !== undefined || h.host in REACHABLE_KEYS, h.host).toBe(true);
      expect(h.names?.feed !== undefined || h.names?.app !== undefined || h.setIn in REACHABLE_KEYS || variable.test(h.setIn), h.setIn).toBe(true);
      if (h.note) expect(h.note in REACHABLE_KEYS, h.note).toBe(true);
    }
  });
});
