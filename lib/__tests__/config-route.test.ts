import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { isConfigData } from '@/lib/config-validation';

// The route consults admin-dashboard overrides (ADMIN_CONFIG_DIR, default
// data/admin) before env vars. Point it at an empty temp dir so local admin
// state on the developer's machine can't leak into these env-driven
// assertions. Set directly (not via vi.stubEnv) so unstubAllEnvs() between
// tests can't clear it - the config-manager singleton caches it on first load.
process.env.ADMIN_CONFIG_DIR = mkdtempSync(path.join(tmpdir(), 'bw-config-route-'));

// Mock NextResponse before importing the route
vi.mock('next/server', () => ({
  NextResponse: {
    json: (data: unknown, init?: { headers?: HeadersInit }) => ({
      json: async () => data,
      headers: new Headers(init?.headers),
    }),
  },
}));

vi.mock('@/lib/logger', () => ({
  configureLogger: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// Env vars these tests drive. Stubbed to undefined before each test so the
// developer's / CI's real environment (and any other test file sharing this
// worker's process.env) can't leak in.
const MANAGED_ENV = [
  'APP_NAME', 'NEXT_PUBLIC_APP_NAME', 'JMAP_SERVER_URL', 'NEXT_PUBLIC_JMAP_SERVER_URL',
  'OAUTH_ENABLED', 'OAUTH_CLIENT_ID', 'OAUTH_ISSUER_URL', 'SESSION_SECRET',
  'SESSION_SECRET_FILE', 'SETTINGS_SYNC_ENABLED', 'STALWART_FEATURES', 'DEV_MOCK_JMAP',
  'FAVICON_URL', 'APP_LOGO_LIGHT_URL', 'APP_LOGO_DARK_URL', 'LOGIN_COMPANY_NAME',
  'LOGIN_IMPRINT_URL', 'LOGIN_PRIVACY_POLICY_URL', 'LOGIN_WEBSITE_URL', 'DOMAIN_BRANDING',
  'JMAP_SERVERS', 'JMAP_SERVER_AUTO_PICK_BY_DOMAIN', 'SOURCE_CODE_URL', 'LOGIN_SHOW_REMEMBER_ME', 'BROWSER_SESSION_SIGN_IN',
  'ACCESSIBILITY_STATEMENT_URL', 'ACCESSIBILITY_FEEDBACK_URL', 'HELP_URL', 'EASY_READ_URL', 'SIGN_LANGUAGE_URL',
  'LOGIN_USERNAME_PLACEHOLDER', 'TRUSTED_AUTHSERV_IDS', 'OAUTH_RESOURCE', 'LOGIN_FORGOT_PASSWORD_URL',
  'STALWART_VERSION', 'STALWART_FREE_BUSY_SHARING', 'ALLOW_CUSTOM_JMAP_ENDPOINT', 'FAVICON_UPSTREAM_URL',
  'LOGIN_WELCOME_TITLE', 'LOGIN_WELCOME_TEXT',
] as const;

describe('config API route', () => {
  // Unique per-test dirs so the SESSION_SECRET_FILE tests never share a path;
  // removed synchronously in afterEach (the old fire-and-forget async unlink of
  // a shared ./session-secret raced across tests under the full suite).
  const tempDirs: string[] = [];
  function secretFile(contents = 'test-secret'): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'bw-secret-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'session-secret');
    writeFileSync(file, contents);
    return file;
  }

  beforeEach(() => {
    for (const key of MANAGED_ENV) vi.stubEnv(key, undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function mockRequest(headers: Record<string, string> = {}): unknown {
    const lc: Record<string, string> = {};
    for (const [k, v] of Object.entries(headers)) lc[k.toLowerCase()] = v;
    return {
      headers: {
        get(name: string) {
          return lc[name.toLowerCase()] ?? null;
        },
      },
    };
  }

  async function getConfig(headers?: Record<string, string>) {
    // Re-import to pick up env changes
    const { GET } = await import('@/app/api/config/route');
    const response = await GET(mockRequest(headers) as Parameters<typeof GET>[0]);
    const config = await response.json();
    expect(isConfigData(config)).toBe(true);
    return config;
  }

  it('prevents caching host-specific runtime configuration', async () => {
    const { GET } = await import('@/app/api/config/route');
    const response = await GET(mockRequest() as Parameters<typeof GET>[0]);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(response.headers.get('CDN-Cache-Control')).toBe('no-store');
    expect(response.headers.get('Vary')).toBe('Host, X-Forwarded-Host');
  });

  it('should return defaults when no env vars are set', async () => {
    const config = await getConfig();

    expect(config.appName).toBe('Webmail');
    expect(config.jmapServerUrl).toBe('');
    expect(config.oauthEnabled).toBe(false);
    expect(config.oauthClientId).toBe('');
    expect(config.oauthIssuerUrl).toBe('');
    expect(config.rememberMeEnabled).toBe(false);
    expect(config.settingsSyncEnabled).toBe(false);
    expect(config.stalwartFeaturesEnabled).toBe(true);
    expect(config.devMode).toBe(false);
    expect(config.loginCompanyName).toBe('');
    expect(config.loginImprintUrl).toBe('');
    expect(config.loginPrivacyPolicyUrl).toBe('');
    expect(config.loginWebsiteUrl).toBe('');
    expect(config.faviconUrl).toBe('/branding/Bulwark_Favicon.svg');
    expect(config.appLogoLightUrl).toBe('');
    expect(config.appLogoDarkUrl).toBe('');
    expect(config.sourceCodeUrl).toBe('');
    expect(config.customFaviconUpstream).toBe(false);
  });

  it('tells the browser when FAVICON_UPSTREAM_URL points at the admin\'s own host', async () => {
    vi.stubEnv('FAVICON_UPSTREAM_URL', 'https://icons.corp.example/icon?url=https://{domain}');
    expect((await getConfig()).customFaviconUpstream).toBe(true);
    vi.stubEnv('FAVICON_UPSTREAM_URL', 'https://icons.duckduckgo.com/ip3/{domain}.ico');
    expect((await getConfig()).customFaviconUpstream).toBe(false);
    vi.stubEnv('FAVICON_UPSTREAM_URL', 'https://{domain}.icons.corp.example/icon');
    expect((await getConfig()).customFaviconUpstream).toBe(false);
  });

  it('says whether the one server refuses hidden free/busy only when version >= 1.3.2 and STALWART_FREE_BUSY_SHARING is set (#2218)', async () => {
    expect((await getConfig()).refusesHiddenFreeBusy).toBe(false);
    vi.stubEnv('STALWART_VERSION', '1.3.2');
    expect((await getConfig()).refusesHiddenFreeBusy).toBe(false);
    vi.stubEnv('STALWART_FREE_BUSY_SHARING', 'true');
    expect((await getConfig()).refusesHiddenFreeBusy).toBe(true);
    for (const value of ['"true"', 'on', 'true # stalwart 1.4']) {
      vi.stubEnv('STALWART_FREE_BUSY_SHARING', value);
      expect((await getConfig()).refusesHiddenFreeBusy).toBe(true);
    }
    vi.stubEnv('STALWART_FREE_BUSY_SHARING', 'true');

    vi.stubEnv('STALWART_VERSION', '1.3.1');
    expect((await getConfig()).refusesHiddenFreeBusy).toBe(false);
    vi.stubEnv('STALWART_VERSION', '1.3.2-rc1');
    expect((await getConfig()).refusesHiddenFreeBusy).toBe(false);
    vi.stubEnv('STALWART_VERSION', '1.3.2');

    // The version says nothing about another server people sign in to.
    vi.stubEnv('ALLOW_CUSTOM_JMAP_ENDPOINT', 'true');
    expect((await getConfig()).refusesHiddenFreeBusy).toBe(false);
    vi.stubEnv('ALLOW_CUSTOM_JMAP_ENDPOINT', undefined);
    vi.stubEnv('JMAP_SERVERS', JSON.stringify([{ id: 'a', label: 'A', url: 'https://a.example' }]));
    expect((await getConfig()).refusesHiddenFreeBusy).toBe(false);
  });

  // The domain lists name every organisation served by this instance.
  it('lists the domains of each server only when the login page picks servers by domain', async () => {
    vi.stubEnv('JMAP_SERVERS', JSON.stringify([{ id: 'a', label: 'A', url: 'https://a.example', domains: ['acme.example'] }]));
    expect((await getConfig()).jmapServers[0].domains).toEqual([]);

    vi.stubEnv('JMAP_SERVER_AUTO_PICK_BY_DOMAIN', 'true');
    expect((await getConfig()).jmapServers[0].domains).toEqual(['acme.example']);
  });

  describe('a host bound to one server (#2273)', () => {
    const ORG1 = { id: 'org1', label: 'Org 1', url: 'https://jmap.org1.example', oauth: { clientId: 'one', issuerUrl: 'https://auth.org1.example' } };
    const ORG2 = { id: 'org2', label: 'Org 2', url: 'https://jmap.org2.example', oauth: { issuerUrl: 'https://auth.org2.example', clientSecret: 'shh' } };
    const BRIDGE = { id: 'bridge', label: 'Bridge', url: 'https://bridge.example', extraAccountOnly: true };

    beforeEach(() => {
      vi.stubEnv('JMAP_SERVER_URL', 'https://jmap.org1.example');
      vi.stubEnv('OAUTH_CLIENT_ID', 'global');
      vi.stubEnv('OAUTH_ISSUER_URL', 'https://auth.org1.example');
      vi.stubEnv('JMAP_SERVERS', JSON.stringify([ORG1, ORG2, BRIDGE]));
      vi.stubEnv('DOMAIN_BRANDING', JSON.stringify([
        { host: 'mail.org1.example', loginServerId: 'org1' },
        { host: '*.org2.example', loginServerId: 'org2' },
        { host: 'mail.gone.example', loginServerId: 'gone' },
        { host: 'mail.bridge.example', loginServerId: 'bridge' },
        { host: 'mail.plain.example', loginCompanyName: 'Plain' },
      ]));
    });

    const ids = (config: { jmapServers: { id: string }[] }) => config.jmapServers.map((s) => s.id);

    it('gets that server only, and no trace of the others', async () => {
      const config = await getConfig({ host: 'mail.org2.example' });
      expect(ids(config)).toEqual(['org2']);
      expect(config).toMatchObject({ jmapServerUrl: ORG2.url, oauthIssuerUrl: 'https://auth.org2.example', oauthClientId: 'global' });
      expect(JSON.stringify(config)).not.toMatch(/org1|bridge|shh/);
    });

    it('is told by the host the proxy forwards, not the one behind it', async () => {
      expect(ids(await getConfig({ host: 'webmail:3000', 'x-forwarded-host': 'mail.org1.example' }))).toEqual(['org1']);
    });

    it.each(['mail.plain.example', 'elsewhere.example'])('leaves %s with every server, as without the setting', async (host) => {
      const config = await getConfig({ host });
      expect(ids(config)).toEqual(['org1', 'org2', 'bridge']);
      expect(config).toMatchObject({ jmapServerUrl: 'https://jmap.org1.example', oauthIssuerUrl: 'https://auth.org1.example' });
    });

    it.each([['gone', 'mail.gone.example'], ['bridge', 'mail.bridge.example']])('ignores a binding to "%s" and logs it once', async (loginServerId, host) => {
      const { logger } = await import('@/lib/logger');
      vi.mocked(logger.warn).mockClear();
      expect(ids(await getConfig({ host }))).toEqual(['org1', 'org2', 'bridge']);
      await getConfig({ host });
      expect(vi.mocked(logger.warn).mock.calls.filter(([, details]) => (details as { host?: string })?.host === host))
        .toEqual([[expect.stringContaining('DOMAIN_BRANDING'), { host, loginServerId }]]);
    });
  });

  it('hands the trusted mail servers to the browser as a list of hostnames', async () => {
    expect((await getConfig()).trustedAuthservIds).toEqual([]);
    vi.stubEnv('TRUSTED_AUTHSERV_IDS', ' MX.Google.com., gateway.example.com,*.example.net mx.google.com');
    expect((await getConfig()).trustedAuthservIds).toEqual(['mx.google.com', 'gateway.example.com']);
  });

  it('should use runtime env vars over defaults', async () => {
    vi.stubEnv('APP_NAME', 'My Mail');
    vi.stubEnv('JMAP_SERVER_URL', 'https://mail.example.com');

    const config = await getConfig();

    expect(config.appName).toBe('My Mail');
    expect(config.jmapServerUrl).toBe('https://mail.example.com');
  });

  it('should fall back to NEXT_PUBLIC_ vars when runtime vars are unset', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_NAME', 'Legacy Mail');
    vi.stubEnv('NEXT_PUBLIC_JMAP_SERVER_URL', 'https://legacy.example.com');

    const config = await getConfig();

    expect(config.appName).toBe('Legacy Mail');
    expect(config.jmapServerUrl).toBe('https://legacy.example.com');
  });

  it('should prefer runtime vars over NEXT_PUBLIC_ vars', async () => {
    vi.stubEnv('APP_NAME', 'Runtime');
    vi.stubEnv('NEXT_PUBLIC_APP_NAME', 'BuildTime');

    const config = await getConfig();

    expect(config.appName).toBe('Runtime');
  });

  it('serves a welcome text that is not a string as empty, not as a broken config', async () => {
    vi.stubEnv('DOMAIN_BRANDING', undefined);
    const { configManager } = await import('@/lib/admin/config-manager');
    const get = configManager.get.bind(configManager);
    const spy = vi.spyOn(configManager, 'get').mockImplementation(((key: string, fallback?: unknown) =>
      key.startsWith('loginWelcome') ? 42 : get(key, fallback)) as typeof configManager.get);
    try {
      const config = await getConfig();
      expect(config.loginWelcomeTitle).toBe('');
      expect(config.loginWelcomeText).toBe('');
    } finally {
      spy.mockRestore();
    }
  });

  it('should return login page customization values', async () => {
    vi.stubEnv('LOGIN_COMPANY_NAME', 'Acme Corp');
    vi.stubEnv('LOGIN_IMPRINT_URL', 'https://acme.com/imprint');
    vi.stubEnv('LOGIN_PRIVACY_POLICY_URL', 'https://acme.com/privacy');
    vi.stubEnv('LOGIN_WEBSITE_URL', 'https://acme.com');

    const config = await getConfig();

    expect(config.loginCompanyName).toBe('Acme Corp');
    expect(config.loginImprintUrl).toBe('https://acme.com/imprint');
    expect(config.loginPrivacyPolicyUrl).toBe('https://acme.com/privacy');
    expect(config.loginWebsiteUrl).toBe('https://acme.com');
  });

  it('publishes the login email placeholder, empty when unset (#1423)', async () => {
    expect((await getConfig()).loginUsernamePlaceholder).toBe('');

    vi.stubEnv('LOGIN_USERNAME_PLACEHOLDER', 'max.mustermann@acme.example');
    expect((await getConfig()).loginUsernamePlaceholder).toBe('max.mustermann@acme.example');
  });

  it('publishes the account page link, as a URL or a path, and drops other values (#1570)', async () => {
    expect((await getConfig()).accountManagementUrl).toBe('');
    vi.stubEnv('ACCOUNT_MANAGEMENT_URL', '/account/');
    vi.stubEnv('ACCOUNT_MANAGEMENT_LABEL', 'Security');
    const config = await getConfig();
    expect(config.accountManagementUrl).toBe('/account/');
    expect(config.accountManagementLabel).toBe('Security');
    vi.stubEnv('ACCOUNT_MANAGEMENT_URL', 'javascript:alert(1)');
    expect((await getConfig()).accountManagementUrl).toBe('');
  });

  it('publishes the source code URL for the About card (#1161)', async () => {
    vi.stubEnv('SOURCE_CODE_URL', 'https://git.example.com/acme/webmail/tree/v1.2.3');

    expect((await getConfig()).sourceCodeUrl).toBe('https://git.example.com/acme/webmail/tree/v1.2.3');
  });

  it.each(['javascript:alert(1)', '/relative/path'])(
    'drops a source code URL that is not absolute http(s): %s',
    async (value) => {
      vi.stubEnv('SOURCE_CODE_URL', value);

      expect((await getConfig()).sourceCodeUrl).toBe('');
    },
  );

  it('publishes the accessibility and help links (OP-01)', async () => {
    vi.stubEnv('ACCESSIBILITY_STATEMENT_URL', 'https://acme.com/accessibility');
    vi.stubEnv('ACCESSIBILITY_FEEDBACK_URL', 'barriers@acme.com');
    vi.stubEnv('HELP_URL', 'https://acme.com/help');
    vi.stubEnv('EASY_READ_URL', 'https://acme.com/leichte-sprache');
    vi.stubEnv('SIGN_LANGUAGE_URL', 'javascript:alert(1)');

    const config = await getConfig();

    expect(config.accessibilityStatementUrl).toBe('https://acme.com/accessibility');
    // An email address becomes a mail link; a script URL is dropped.
    expect(config.accessibilityFeedbackUrl).toBe('mailto:barriers@acme.com');
    expect(config.helpUrl).toBe('https://acme.com/help');
    expect(config.easyReadUrl).toBe('https://acme.com/leichte-sprache');
    expect(config.signLanguageUrl).toBe('');
  });

  it('serves the forgot password link only as an http(s) URL', async () => {
    expect((await getConfig()).loginForgotPasswordUrl).toBe('');

    vi.stubEnv('LOGIN_FORGOT_PASSWORD_URL', 'https://account.acme.com/forgot');
    expect((await getConfig()).loginForgotPasswordUrl).toBe('https://account.acme.com/forgot');

    vi.stubEnv('LOGIN_FORGOT_PASSWORD_URL', 'javascript:alert(1)');
    expect((await getConfig()).loginForgotPasswordUrl).toBe('');
  });

  it('should enable rememberMe when SESSION_SECRET is set', async () => {
    vi.stubEnv('SESSION_SECRET', 'test-secret');

    const config = await getConfig();

    expect(config.rememberMeEnabled).toBe(true);
  });

  it('should enable rememberMe when SESSION_SECRET_FILE is set', async () => {
    vi.stubEnv('SESSION_SECRET_FILE', secretFile());

    const config = await getConfig();

    expect(config.rememberMeEnabled).toBe(true);
  });

  it('hides the remember-me box unless LOGIN_SHOW_REMEMBER_ME turns it on', async () => {
    vi.stubEnv('SESSION_SECRET', 'test-secret');
    expect((await getConfig()).loginShowRememberMe).toBe(false);

    vi.stubEnv('LOGIN_SHOW_REMEMBER_ME', 'true');
    expect((await getConfig()).loginShowRememberMe).toBe(true);
  });

  it('keeps unticked sign-ins until the browser closes only with BROWSER_SESSION_SIGN_IN and SESSION_SECRET', async () => {
    expect((await getConfig()).browserSessionSignIn).toBe(false);

    vi.stubEnv('BROWSER_SESSION_SIGN_IN', 'true');
    // Nothing can seal the cookie without a secret.
    expect((await getConfig()).browserSessionSignIn).toBe(false);

    vi.stubEnv('SESSION_SECRET', 'test-secret');
    expect((await getConfig()).browserSessionSignIn).toBe(true);
  });

  it('should enable settingsSync only when both SESSION_SECRET and SETTINGS_SYNC_ENABLED are set', async () => {
    vi.stubEnv('SETTINGS_SYNC_ENABLED', 'true');
    const config1 = await getConfig();
    expect(config1.settingsSyncEnabled).toBe(false);

    vi.stubEnv('SESSION_SECRET', 'test-secret');
    const config2 = await getConfig();
    expect(config2.settingsSyncEnabled).toBe(true);
  });

  it('should disable stalwart features when explicitly set to false', async () => {
    vi.stubEnv('STALWART_FEATURES', 'false');

    const config = await getConfig();

    expect(config.stalwartFeaturesEnabled).toBe(false);
  });

  it('should return custom favicon and app logo URLs', async () => {
    vi.stubEnv('FAVICON_URL', '/branding/custom-favicon.svg');
    vi.stubEnv('APP_LOGO_LIGHT_URL', '/branding/my-logo.svg');
    vi.stubEnv('APP_LOGO_DARK_URL', '/branding/my-logo-white.svg');

    const config = await getConfig();

    expect(config.faviconUrl).toBe('/branding/custom-favicon.svg');
    expect(config.appLogoLightUrl).toBe('/branding/my-logo.svg');
    expect(config.appLogoDarkUrl).toBe('/branding/my-logo-white.svg');
  });

  describe('per-domain branding overrides', () => {
    it('overrides the accessibility links per domain', async () => {
      vi.stubEnv('ACCESSIBILITY_STATEMENT_URL', 'https://default.example/accessibility');
      vi.stubEnv('HELP_URL', 'https://default.example/help');
      vi.stubEnv('DOMAIN_BRANDING', JSON.stringify([
        { host: 'mail1.example.com', accessibilityStatementUrl: 'https://one.example/barrierefreiheit' },
      ]));

      const config = await getConfig({ host: 'mail1.example.com' });

      expect(config.accessibilityStatementUrl).toBe('https://one.example/barrierefreiheit');
      expect(config.helpUrl).toBe('https://default.example/help');
    });

    it('overrides the login email placeholder per domain (#1423)', async () => {
      vi.stubEnv('LOGIN_USERNAME_PLACEHOLDER', 'name@default.example');
      vi.stubEnv('DOMAIN_BRANDING', JSON.stringify([
        { host: 'mail1.example.com', loginUsernamePlaceholder: 'name@one.example' },
      ]));

      expect((await getConfig({ host: 'mail1.example.com' })).loginUsernamePlaceholder).toBe('name@one.example');
      expect((await getConfig({ host: 'other.example.com' })).loginUsernamePlaceholder).toBe('name@default.example');
    });

    it('serves the welcome title and text, per domain where one is set (#2068)', async () => {
      expect(await getConfig()).toMatchObject({ loginWelcomeTitle: '', loginWelcomeText: '' });

      vi.stubEnv('LOGIN_WELCOME_TITLE', 'Welcome');
      vi.stubEnv('LOGIN_WELCOME_TEXT', 'For everyone');
      vi.stubEnv('DOMAIN_BRANDING', JSON.stringify([{ host: 'mail1.example.com', loginWelcomeText: 'For one' }]));

      expect(await getConfig({ host: 'mail1.example.com' })).toMatchObject({ loginWelcomeTitle: 'Welcome', loginWelcomeText: 'For one' });
      expect(await getConfig({ host: 'other.example.com' })).toMatchObject({ loginWelcomeTitle: 'Welcome', loginWelcomeText: 'For everyone' });
    });

    it('overrides the forgot password link per domain, as an http(s) URL only', async () => {
      vi.stubEnv('LOGIN_FORGOT_PASSWORD_URL', 'https://default.example/forgot');
      vi.stubEnv('DOMAIN_BRANDING', JSON.stringify([
        { host: 'mail1.example.com', loginForgotPasswordUrl: 'https://one.example/forgot' },
        { host: 'mail2.example.com', loginForgotPasswordUrl: 'javascript:alert(1)' },
      ]));

      expect((await getConfig({ host: 'mail1.example.com' })).loginForgotPasswordUrl).toBe('https://one.example/forgot');
      expect((await getConfig({ host: 'mail2.example.com' })).loginForgotPasswordUrl).toBe('');
      expect((await getConfig({ host: 'other.example.com' })).loginForgotPasswordUrl).toBe('https://default.example/forgot');
    });

    it('falls through field-by-field when the matching entry omits a field', async () => {
      vi.stubEnv('LOGIN_COMPANY_NAME', 'Default Co');
      vi.stubEnv('LOGIN_WEBSITE_URL', 'https://default.example');
      vi.stubEnv('DOMAIN_BRANDING', JSON.stringify([
        { host: 'mail1.example.com', loginCompanyName: 'Brand One' },
      ]));

      const config = await getConfig({ host: 'mail1.example.com' });

      expect(config.loginCompanyName).toBe('Brand One');
      expect(config.loginWebsiteUrl).toBe('https://default.example');
    });

    it('strips the port from the host header before matching', async () => {
      vi.stubEnv('DOMAIN_BRANDING', JSON.stringify([
        { host: 'mail1.example.com', loginCompanyName: 'Brand One' },
      ]));

      const config = await getConfig({ host: 'mail1.example.com:8443' });

      expect(config.loginCompanyName).toBe('Brand One');
    });
  });
});
