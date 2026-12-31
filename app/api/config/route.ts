import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { configManager } from '@/lib/admin/config-manager';
import { parseJmapServers, redactJmapServers } from '@/lib/admin/jmap-servers';
import { hasSessionSecret } from '@/lib/auth/session-secret';
import { getOauthResource, getOauthScopes } from '@/lib/oauth/tokens';
import { httpOrMailtoOrEmpty, httpUrlOrEmpty, httpUrlOrPathOrEmpty } from '@/lib/config-validation';
import type { BrandingOverrideKey } from '@/lib/admin/domain-branding';
import { brandedSetting, hostBranding } from '@/lib/admin/host-branding';
import { loginServerOfHost } from '@/lib/admin/login-server';
import { isNoThirdPartyTrafficOn } from '@/lib/admin/third-party-mode';
import { parsePluginFrameLabel } from '@/lib/plugin-sandbox/frame-origin';
import { browserErrorSettings } from '@/lib/error-reporting/settings';
import { parseTrustedAuthservIds } from '@/lib/trusted-authserv';
import { isVersionSatisfied } from '@/lib/version-compare';
import { envConfiguredFaviconUpstream } from '@/lib/favicon-upstream';
import { envFlag } from '@/lib/env-flag';

/**
 * The first Stalwart that refuses a free/busy lookup the user may not make
 * instead of answering it empty (lib/jmap/free-busy.ts, which is the browser's).
 */
const REFUSES_HIDDEN_FREE_BUSY_SINCE = '1.3.2';
const STABLE_VERSION = /^v?\d+\.\d+(?:\.\d+)?$/i;

/** The browser refuses the whole config for one value of the wrong type. */
const stringOrEmpty = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * Runtime configuration endpoint
 *
 * This endpoint serves configuration values that can be set at runtime
 * via environment variables or admin dashboard overrides, enabling
 * post-build configuration for Docker deployments.
 *
 * Priority order:
 * 1. Per-domain branding override (admin-configured, matched on request host)
 * 2. Admin dashboard overrides (data/admin/config.json)
 * 3. Runtime env vars (APP_NAME, JMAP_SERVER_URL)
 * 4. Build-time env vars (NEXT_PUBLIC_APP_NAME, NEXT_PUBLIC_JMAP_SERVER_URL)
 * 5. Default values
 *
 * On a host bound to a server (DOMAIN_BRANDING `loginServerId`) the server and
 * provider fields are that server's.
 */
export async function GET(request: NextRequest) {
  logger.debug('Config requested');
  await configManager.ensureLoaded();

  const domainOverrides = hostBranding(request);
  const branded = <T,>(key: BrandingOverrideKey, fallback: T): T => brandedSetting(domainOverrides, key, fallback);

  const appName =
    branded<string>('appName', '') || process.env.NEXT_PUBLIC_APP_NAME || 'Webmail';
  // A host bound to one server (#2273) gets that server as its only one, the
  // global server and provider included: the others belong to someone else.
  const boundServer = loginServerOfHost(request);
  const jmapServerUrl = boundServer?.url || configManager.get<string>('jmapServerUrl') || process.env.NEXT_PUBLIC_JMAP_SERVER_URL || '';
  const oauthEnabled = configManager.get<boolean>('oauthEnabled', false);
  const oauthOnly = oauthEnabled && configManager.get<boolean>('oauthOnly', false);
  const oauthPasswordFallbackEnabled =
    oauthOnly && configManager.get<boolean>('oauthPasswordFallbackEnabled', false);
  const stalwartFeaturesEnabled = configManager.get<boolean>('stalwartFeaturesEnabled', true);
  const stalwartJmapPassthroughEnabled =
    stalwartFeaturesEnabled && configManager.get<boolean>('stalwartJmapPassthroughEnabled', true);
  const allowedFrameAncestors = configManager.get<string>('allowedFrameAncestors', '');
  const autoPickByDomain = configManager.get<boolean>('jmapServerAutoPickByDomain', false);
  const jmapServers = boundServer ? [boundServer] : parseJmapServers(configManager.get<unknown>('jmapServers', []));
  const allowCustomJmapEndpoint = configManager.get<boolean>('allowCustomJmapEndpoint', false);
  // STALWART_VERSION is one server's, and setting it alone does not prove
  // Calendar.shareFreeBusy is enabled (a shared group calendar still yields
  // an empty list when sharing is off). Require both on a single server.
  const stalwartVersion = process.env.STALWART_VERSION?.trim() ?? '';
  const stalwartFreeBusySharing = envFlag('STALWART_FREE_BUSY_SHARING') === true;
  const singleServer = !allowCustomJmapEndpoint && !boundServer && jmapServers.length === 0;
  const refusesHiddenFreeBusy = singleServer
    && stalwartFreeBusySharing
    && STABLE_VERSION.test(stalwartVersion)
    && isVersionSatisfied(stalwartVersion, REFUSES_HIDDEN_FREE_BUSY_SINCE);

  return NextResponse.json(
    {
      appName,
      jmapServerUrl,
      oauthEnabled,
      oauthOnly,
      oauthPasswordFallbackEnabled,
      oauthClientId: boundServer?.oauth?.clientId || configManager.get<string>('oauthClientId', ''),
      oauthIssuerUrl: boundServer ? boundServer.oauth?.issuerUrl ?? '' : configManager.get<string>('oauthIssuerUrl', ''),
      oauthScopes: getOauthScopes(),
      oauthResource: boundServer ? '' : getOauthResource(),
      rememberMeEnabled: hasSessionSecret(),
      bookingPagesEnabled: configManager.get<boolean>('bookingPagesEnabled', false),
      meetingPollsEnabled: configManager.get<boolean>('meetingPollsEnabled', false),
      settingsSyncEnabled: configManager.get<boolean>('settingsSyncEnabled', false) && hasSessionSecret(),
      stalwartFeaturesEnabled,
      stalwartJmapPassthroughEnabled,
      devMode: configManager.get<boolean>('devMode', false),
      faviconUrl: branded<string>('faviconUrl', '/branding/Bulwark_Favicon.svg'),
      appLogoLightUrl: branded<string>('appLogoLightUrl', ''),
      appLogoDarkUrl: branded<string>('appLogoDarkUrl', ''),
      loginLogoLightUrl: branded<string>('loginLogoLightUrl', '/branding/Bulwark_Logo_Color.svg'),
      loginLogoDarkUrl: branded<string>('loginLogoDarkUrl', '/branding/Bulwark_Logo_White.svg'),
      loginCompanyName: branded<string>('loginCompanyName', ''),
      loginImprintUrl: branded<string>('loginImprintUrl', ''),
      loginPrivacyPolicyUrl: branded<string>('loginPrivacyPolicyUrl', ''),
      loginWebsiteUrl: branded<string>('loginWebsiteUrl', ''),
      loginUsernamePlaceholder: branded<string>('loginUsernamePlaceholder', ''),
      loginForgotPasswordUrl: httpUrlOrEmpty(branded<string>('loginForgotPasswordUrl', '')),
      loginWelcomeTitle: stringOrEmpty(branded<unknown>('loginWelcomeTitle', '')),
      loginWelcomeText: stringOrEmpty(branded<unknown>('loginWelcomeText', '')),
      loginLogoMaxHeight: configManager.get<string>('loginLogoMaxHeight', ''),
      loginLogoMaxWidth: configManager.get<string>('loginLogoMaxWidth', ''),
      loginShowHeading: configManager.get<boolean>('loginShowHeading', true),
      loginShowSubtitle: configManager.get<boolean>('loginShowSubtitle', true),
      loginShowTotp: configManager.get<boolean>('loginShowTotp', true),
      loginShowTokenLogin: configManager.get<boolean>('loginShowTokenLogin', false),
      desktopBrowserSignIn: configManager.get<boolean>('desktopBrowserSignIn', true),
      loginShowRememberMe: configManager.get<boolean>('loginShowRememberMe', false),
      // Session cookies hold the unticked sign-in, sealed like a remembered one.
      browserSessionSignIn: configManager.get<boolean>('browserSessionSignIn', false) && hasSessionSecret(),
      demoMode: configManager.get<boolean>('demoMode', false),
      allowCustomJmapEndpoint,
      // The domain lists name every organisation served here; the login page
      // only needs them to pick the server by the typed address.
      jmapServers: redactJmapServers(jmapServers)
        .map((server) => (autoPickByDomain ? server : { ...server, domains: [] })),
      jmapServerAutoPickByDomain: autoPickByDomain,
      autoSsoEnabled: configManager.get<boolean>('autoSsoEnabled', false),
      embeddedMode: !!allowedFrameAncestors && allowedFrameAncestors !== "'none'",
      parentOrigin: configManager.get<string>('parentOrigin', ''),
      sourceCodeUrl: httpUrlOrEmpty(configManager.get<string>('sourceCodeUrl', '')),
      // Accessibility and help links, per domain like the legal links.
      accessibilityStatementUrl: httpUrlOrEmpty(branded<string>('accessibilityStatementUrl', '')),
      accessibilityFeedbackUrl: httpOrMailtoOrEmpty(branded<string>('accessibilityFeedbackUrl', '')),
      helpUrl: httpUrlOrEmpty(branded<string>('helpUrl', '')),
      easyReadUrl: httpUrlOrEmpty(branded<string>('easyReadUrl', '')),
      signLanguageUrl: httpUrlOrEmpty(branded<string>('signLanguageUrl', '')),
      accountManagementUrl: httpUrlOrPathOrEmpty(configManager.get<string>('accountManagementUrl', '')),
      accountManagementLabel: configManager.get<string>('accountManagementLabel', ''),
      // Whose Authentication-Results the sender check acts on (lib/trusted-authserv.ts).
      trustedAuthservIds: parseTrustedAuthservIds(configManager.get<string>('trustedAuthservIds', '')),
      stalwartSpamHeaders: configManager.get<boolean>('stalwartSpamHeaders', false),
      refusesHiddenFreeBusy,
      // Where the browser loads privileged plugin frames from (lib/plugin-sandbox/frame-origin.ts).
      pluginFrameSubdomain: parsePluginFrameLabel(configManager.get<string>('pluginFrameSubdomain', '')),
      // Browser-side switches of lib/outgoing-hosts.ts read this (#903).
      noThirdPartyTraffic: await isNoThirdPartyTrafficOn(),
      // FAVICON_UPSTREAM_URL points at a host the admin configured, so sender
      // icons stay available even in the mode.
      customFaviconUpstream: envConfiguredFaviconUpstream() !== null,
      // Error reporting (lib/error-reporting/client.ts): off unless a DSN is
      // set or this server counts errors. The DSN is public by design.
      errorReporting: await browserErrorSettings(),
    },
    {
      // Runtime settings can change without new asset URLs. Prevent stale
      // browser/proxy responses, retaining Vary for host-specific branding.
      headers: {
        Vary: 'Host, X-Forwarded-Host',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        'CDN-Cache-Control': 'no-store',
      },
    },
  );
}
