// Admin dashboard types

import { TOKEN_AUTH_METHODS } from '@/lib/oauth/client-auth';
import type { ThemeLayout } from '@/lib/theme-layout';
import type { OrganisationPolicy } from './organisation-policy';
import type { PolicyScope } from './policy-scopes';

/**
 * Operator-authored admin record. Lives in admin.json under the config dir
 * and can be mounted read-only after setup. Only the password hash itself
 * is config; mutable timestamps live in AdminStateData.
 */
export interface AdminConfigData {
  passwordHash: string | undefined;
  passwordHashFile: string | undefined;
}

/**
 * Runtime-mutable admin record. Lives in admin-state.json under the state
 * dir. Updated on every login and password change, so it must stay writable.
 */
export interface AdminStateData {
  createdAt: string;
  lastLogin: string | null;
  passwordChangedAt: string;
  /** Moves on with every new admin password; tokens of an older one are refused. */
  sessionGeneration?: number;
  /** Tokens signed out by a logout, by id, with the exp they would have run until. */
  revokedSessions?: Record<string, number>;
  adminSessions?: Record<string, AdminSessionRecord>;
}

export interface AdminSessionRecord {
  delegationVersion?: string;
  name?: string;
  via: AdminSignInRoute | 'password' | 'unknown';
  client: string;
  started: number;
  active: number;
  expires: number;
}

export interface AdminSessionPayload {
  caseIdentity?: { issuer: string; account: string };
  delegation?: import('./delegation').Delegation;
  role: 'admin';
  iat: number;
  exp: number;
  /** Token id, for signing this one token out. */
  sid: string;
  /** AdminStateData.sessionGeneration it was issued in. */
  gen: number;
  /**
   * Cookie slot of the Stalwart admin login that opened it without the admin
   * password. Signing that login out of the webmail ends it. Absent for a
   * session opened with the admin password.
   */
  slot?: number;
  /**
   * The mail account that opened it, as its mail server named it. Absent for
   * a session opened with the admin password.
   */
  name?: string;
  /** What let that account in. Absent for the admin password. */
  via?: AdminSignInRoute;
  /** The admin group that let it in, for `via: 'group'`. */
  group?: string;
  /** Its mail server, normalized. */
  server?: string;
  /** The login name its cookie slot was signed in with. */
  login?: string;
}

/**
 * What lets a mail account into the dashboard without the admin password:
 * being a superuser of its mail server, being listed in `adminAccounts`, or
 * being in one of the identity provider's `adminGroups`.
 */
export type AdminSignInRoute = 'superuser' | 'account_list' | 'group';

/** Who an audit entry is by: the session's account, or the shared admin password. */
export interface AuditActor {
  delegated?: boolean;
  name?: string;
  via: 'password' | AdminSignInRoute;
}

export interface SettingRestriction {
  locked?: boolean;
  value?: unknown;
  hidden?: boolean;
  allowedValues?: unknown[];
  min?: number;
  max?: number;
}

export interface FeatureGates {
  pluginsEnabled: boolean;
  pluginsUploadEnabled: boolean;
  requirePluginApproval: boolean;
  themesEnabled: boolean;
  sidebarAppsEnabled: boolean;
  userThemesEnabled: boolean;
  settingsExportEnabled: boolean;
  customKeywordsEnabled: boolean;
  templatesEnabled: boolean;
  calendarEnabled: boolean;
  calendarTasksEnabled: boolean;
  smimeEnabled: boolean;
  externalContentEnabled: boolean;
  debugModeEnabled: boolean;
  folderIconsEnabled: boolean;
  hoverActionsConfigEnabled: boolean;
  tabTitleSubjectEnabled: boolean;
  filesEnabled: boolean;
  contactsEnabled: boolean;
  /** @deprecated Folded into `crossAllViewEnabled`; normalized forward on policy load. */
  allMailViewEnabled: boolean;
  crossUnreadViewEnabled: boolean;
  crossStarredViewEnabled: boolean;
  crossAllViewEnabled: boolean;
  unifiedCrossAccountEnabled: boolean;
  /** Encrypted account list kept on the server, restorable on another device. */
  accountArchiveEnabled: boolean;
  /** Lets that list carry mailbox passwords, so a restore signs in by itself. */
  accountArchivePasswordsEnabled: boolean;
  /** Composer "Custom" From: free-text sender address instead of an identity. */
  customFromEnabled: boolean;
  subAddressingEnabled: boolean;
  /** The Archive action on messages (button, menus, hover, swipe, shortcut). */
  archiveActionEnabled: boolean;
  /** The sidebar lists the Tags above the shared mailboxes instead of below them. */
  tagsAboveSharedEnabled: boolean;
  /** Booking, parcel and order cards read from schema.org markup in mail. */
  structuredMailEnabled: boolean;
  /**
   * Remote pictures in mail load through this server (/api/remote-content),
   * so senders don't see the reader's address (#1021). Global only.
   */
  remoteContentProxyEnabled: boolean;
}

export const DEFAULT_FEATURE_GATES: FeatureGates = {
  pluginsEnabled: false,
  // Users rarely have a plugin ZIP; the admin's plugins are what they get.
  // A policy saved before this change keeps its stored value.
  pluginsUploadEnabled: false,
  requirePluginApproval: true,
  themesEnabled: true,
  sidebarAppsEnabled: true,
  userThemesEnabled: true,
  settingsExportEnabled: true,
  customKeywordsEnabled: true,
  templatesEnabled: true,
  calendarEnabled: true,
  calendarTasksEnabled: true,
  smimeEnabled: true,
  externalContentEnabled: true,
  debugModeEnabled: true,
  folderIconsEnabled: true,
  hoverActionsConfigEnabled: true,
  tabTitleSubjectEnabled: true,
  filesEnabled: true,
  contactsEnabled: true,
  allMailViewEnabled: false,
  crossUnreadViewEnabled: false,
  crossStarredViewEnabled: false,
  crossAllViewEnabled: false,
  unifiedCrossAccountEnabled: true,
  accountArchiveEnabled: false,
  accountArchivePasswordsEnabled: false,
  customFromEnabled: true,
  subAddressingEnabled: true,
  archiveActionEnabled: true,
  tagsAboveSharedEnabled: false,
  structuredMailEnabled: true,
  remoteContentProxyEnabled: false,
};

export type ColorMode = 'light' | 'dark' | 'system';

export interface ThemePolicy {
  /** Built-in theme IDs that are disabled (hidden from users) */
  disabledBuiltinThemes: string[];
  /** Admin-deployed theme IDs that are disabled (hidden from users) */
  disabledThemes: string[];
  /** Default theme ID for new users (null = system default) */
  defaultThemeId: string | null;
  /** Color mode for users who have not picked one (null = system) */
  defaultColorMode: ColorMode | null;
  /** Every user gets defaultColorMode (system when unset) and cannot switch it */
  lockColorMode: boolean;
}

/** An admin theme as clients download it: what /api/plugins lists for each theme. */
export interface SignInTheme {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  variants: string[];
  forceEnabled: boolean;
  hasSkin: boolean;
  /** What the theme sets of the layout (lib/theme-layout.ts). */
  layout?: ThemeLayout;
  contentHash?: string;
}

export const DEFAULT_THEME_POLICY: ThemePolicy = {
  disabledBuiltinThemes: [],
  disabledThemes: [],
  defaultThemeId: null,
  defaultColorMode: null,
  lockColorMode: false,
};

/** One entry of the Web Push relay list users can pick from. */
export interface PushRelayOption {
  /** Name shown in the relay picker. Empty falls back to the URL host. */
  label: string;
  /** Relay base URL, without a trailing slash. */
  url: string;
}

/**
 * A sidebar app the operator ships to every user (#931). Same shape as the
 * user's own `SidebarApp`, but the id is issued by the admin UI and the entry
 * is read-only in the client - users see it in the rail without configuring
 * anything, and cannot edit or delete it.
 */
export interface AdminSidebarApp {
  id: string;
  name: string;
  url: string;
  /** Lucide icon name (e.g. 'Globe'). */
  icon: string;
  /**
   * An image drawn in place of `icon` (an app's own logo): https, on the app's
   * own origin. Only for apps of the policy; `icon` shows when it fails to load.
   */
  iconUrl?: string;
  /** Open in a new browser tab, or embedded in an iframe. */
  openMode: 'tab' | 'inline';
  showOnMobile: boolean;
  /**
   * The app reports its unread count to its rail icon (`bulwark:app-badge`
   * from its own frame), so an inline app that says nothing within SILENT_MS of
   * its frame's load is marked "?" (stores/sidebar-app-frames-store.ts). Every
   * inline app's report is drawn; this only says to expect one.
   */
  badge?: boolean;
  /**
   * Browser features an inline app of the policy may use in its frame
   * (lib/sidebar-apps.ts, SIDEBAR_APP_FEATURES). Never honoured for a user's
   * own app.
   */
  allow?: SidebarAppFeature[];
}

/** What an operator may grant an inline sidebar app's frame. */
export type SidebarAppFeature = 'clipboard-write' | 'microphone' | 'camera' | 'display-capture' | 'fullscreen';

export interface SettingsPolicy {
  restrictions: Record<string, SettingRestriction>;
  features: FeatureGates;
  defaults: Record<string, unknown>;
  themePolicy: ThemePolicy;
  /** Plugin IDs that are force-enabled (users cannot disable) */
  forceEnabledPlugins: string[];
  /** Theme IDs that are force-enabled (users cannot deactivate) */
  forceEnabledThemes: string[];
  /**
   * Only in the answer to visitors who are not signed in: the admin theme
   * the sign-in page shows (lib/admin/sign-in-theme.ts), null for none.
   */
  signInTheme?: SignInTheme | null;
  /**
   * Extra Web Push relays offered alongside the built-in default. Users pick
   * from this list; only admins can introduce a relay URL.
   */
  pushRelays?: PushRelayOption[];
  /** Relay preselected for users. Empty means the built-in default. */
  pushRelayUrl?: string;
  /** When true, users are pinned to pushRelayUrl and cannot pick another relay. */
  pushRelayUrlLocked?: boolean;
  /**
   * Sidebar apps shown to every user, ahead of their own. Read-only in the
   * client; sanitized on policy load and save. Independent of the
   * `sidebarAppsEnabled` gate, which only governs *user-added* apps - an
   * operator can ship a fixed set while forbidding custom ones.
   */
  defaultSidebarApps?: AdminSidebarApp[];
  /** Organisation settings (signatures, external mail, sessions...); lib/admin/organisation-policy.ts. */
  organisation?: OrganisationPolicy;
  /**
   * Overrides per domain or group, applied on top of the rest for the
   * accounts they match (lib/admin/policy-scopes.ts). The effective policy
   * a client works with has none.
   */
  scopes?: PolicyScope[];
  /**
   * Show only accounts in the domains of the signed-in account's addresses,
   * aliases included, wherever Bulwark lists the server's accounts: contacts
   * directory, recipient suggestions, sharing, delegation, free/busy and the
   * plugins' lookups (lib/directory-scope.ts). It narrows what Bulwark shows,
   * not what the server answers. Stalwart reports an account's name as its
   * address, so accounts named without a domain are left out.
   */
  directorySameDomainOnly?: boolean;
  /**
   * Account names (the part before the @) left out of those lists for
   * everyone, such as noreply. Lowercase; sanitized on policy load and save.
   */
  directoryHiddenLocalparts?: string[];
}

/** Set to `public` on a policy answered with the pre-login subset. */
export const POLICY_SCOPE_HEADER = 'X-Bulwark-Policy-Scope';

/**
 * The domains a policy's scopes were picked for (comma-separated); absent
 * when it holds every scope (admin, or a server that can't tell users apart).
 */
export const POLICY_DOMAINS_HEADER = 'X-Bulwark-Policy-Domains';

export const DEFAULT_POLICY: SettingsPolicy = {
  restrictions: {},
  features: { ...DEFAULT_FEATURE_GATES },
  defaults: {},
  themePolicy: { ...DEFAULT_THEME_POLICY },
  forceEnabledPlugins: [],
  forceEnabledThemes: [],
  pushRelays: [],
  pushRelayUrl: '',
  pushRelayUrlLocked: false,
  defaultSidebarApps: [],
  directorySameDomainOnly: false,
  directoryHiddenLocalparts: [],
};

export const AUDIT_OUTCOMES = ['success', 'failure', 'denied', 'unknown'] as const;
export type AuditOutcome = typeof AUDIT_OUTCOMES[number];

export interface AuditEntry {
  ts: string;
  action: string;
  outcome: AuditOutcome;
  /** Shared with the server log and the request trace. Absent on older entries. */
  correlationId?: string;
  detail: Record<string, unknown>;
  ip: string;
  /** The admin session the action ran in; absent when it ran in none. */
  actor?: AuditActor;
}

/** Config keys that map to environment variables */
export const CONFIG_ENV_MAP: Record<string, { envVar?: string; fileEnvVar?: string; fileKey?: string; type: 'string' | 'boolean' | 'url' | 'enum' | 'json'; defaultValue: unknown; enumValues?: string[] }> = {
  appName: { envVar: 'APP_NAME', type: 'string', defaultValue: 'Webmail' },
  appShortName: { envVar: 'APP_SHORT_NAME', type: 'string', defaultValue: '' },
  appDescription: { envVar: 'APP_DESCRIPTION', type: 'string', defaultValue: '' },
  searchEngineIndexing: { envVar: 'SEARCH_ENGINE_INDEXING', type: 'boolean', defaultValue: false },
  jmapServerUrl: { envVar: 'JMAP_SERVER_URL', type: 'url', defaultValue: '' },
  // Where Bulwark's own server reaches jmapServerUrl, e.g. a container name;
  // browsers keep using jmapServerUrl (#1294, lib/stalwart/internal-url.ts).
  jmapInternalServerUrl: { envVar: 'JMAP_INTERNAL_SERVER_URL', type: 'url', defaultValue: '' },
  stalwartFeaturesEnabled: { envVar: 'STALWART_FEATURES', type: 'boolean', defaultValue: true },
  // Server-side switch for /api/account/stalwart/jmap. Independent of the UI
  // flag above so operators can keep the client features but block the
  // credential-bearing passthrough entirely (#904).
  stalwartJmapPassthroughEnabled: { envVar: 'STALWART_JMAP_PASSTHROUGH_ENABLED', type: 'boolean', defaultValue: true },
  demoMode: { envVar: 'DEMO_MODE', type: 'boolean', defaultValue: false },
  devMode: { envVar: 'DEV_MOCK_JMAP', type: 'boolean', defaultValue: false },
  faviconUrl: { envVar: 'FAVICON_URL', type: 'url', defaultValue: '/branding/Bulwark_Favicon.svg' },
  pwaIconUrl: { envVar: 'PWA_ICON_URL', type: 'url', defaultValue: '' },
  // The small mark in the Android status bar for push notifications. Android
  // draws only its transparency, so it has to be a cut-out on transparency;
  // an opaque app icon turns into a solid blob there (#915). Empty uses the
  // bundled Bulwark mark (/api/notification-badge).
  notificationBadgeUrl: { envVar: 'NOTIFICATION_BADGE_URL', type: 'url', defaultValue: '' },
  pwaScreenshotMobileUrl: { envVar: 'PWA_SCREENSHOT_MOBILE_URL', type: 'url', defaultValue: '' },
  pwaScreenshotDesktopUrl: { envVar: 'PWA_SCREENSHOT_DESKTOP_URL', type: 'url', defaultValue: '' },
  pwaThemeColor: { envVar: 'PWA_THEME_COLOR', type: 'string', defaultValue: '#ffffff' },
  pwaBackgroundColor: { envVar: 'PWA_BACKGROUND_COLOR', type: 'string', defaultValue: '#ffffff' },
  appLogoLightUrl: { envVar: 'APP_LOGO_LIGHT_URL', type: 'url', defaultValue: '' },
  appLogoDarkUrl: { envVar: 'APP_LOGO_DARK_URL', type: 'url', defaultValue: '' },
  loginLogoLightUrl: { envVar: 'LOGIN_LOGO_LIGHT_URL', type: 'url', defaultValue: '/branding/Bulwark_Logo_Color.svg' },
  loginLogoDarkUrl: { envVar: 'LOGIN_LOGO_DARK_URL', type: 'url', defaultValue: '/branding/Bulwark_Logo_White.svg' },
  loginCompanyName: { envVar: 'LOGIN_COMPANY_NAME', type: 'string', defaultValue: '' },
  loginImprintUrl: { envVar: 'LOGIN_IMPRINT_URL', type: 'url', defaultValue: '' },
  loginPrivacyPolicyUrl: { envVar: 'LOGIN_PRIVACY_POLICY_URL', type: 'url', defaultValue: '' },
  loginWebsiteUrl: { envVar: 'LOGIN_WEBSITE_URL', type: 'url', defaultValue: '' },
  // Placeholder of the email field on the login page, e.g. the company's own
  // address format. Empty uses the translation (login.username_placeholder).
  loginUsernamePlaceholder: { envVar: 'LOGIN_USERNAME_PLACEHOLDER', type: 'string', defaultValue: '' },
  // Where users reset a forgotten password, e.g. the provider's account
  // portal. The login page links there under the password field. Empty
  // shows no link. Only http(s) URLs are used.
  loginForgotPasswordUrl: { envVar: 'LOGIN_FORGOT_PASSWORD_URL', type: 'url', defaultValue: '' },
  // The operator's words to users on the login page (#2068): in the card, or
  // beside it with the split layout. The text takes paragraphs, bold, italic
  // and links (components/auth/login-welcome.tsx). Empty shows nothing.
  loginWelcomeTitle: { envVar: 'LOGIN_WELCOME_TITLE', type: 'string', defaultValue: '' },
  loginWelcomeText: { envVar: 'LOGIN_WELCOME_TEXT', type: 'string', defaultValue: '' },
  // Where users get the source of the build they are running (AGPL-3.0 §13).
  // Operators of a modified build point it at their fork; the About card then
  // links there instead of the upstream repository (#1161). Empty = upstream.
  sourceCodeUrl: { envVar: 'SOURCE_CODE_URL', type: 'url', defaultValue: '' },
  // Accessibility and help links (OP-01; WCAG 3.2.6, BITV 2.0 §4 and §7):
  // shown in the same place on every page, on the login page, in the
  // settings sidebar and in the account menu. Empty hides a link. Only
  // http(s) URLs are used; the feedback link may also be an email address.
  accessibilityStatementUrl: { envVar: 'ACCESSIBILITY_STATEMENT_URL', type: 'url', defaultValue: '' },
  accessibilityFeedbackUrl: { envVar: 'ACCESSIBILITY_FEEDBACK_URL', type: 'string', defaultValue: '' },
  helpUrl: { envVar: 'HELP_URL', type: 'url', defaultValue: '' },
  easyReadUrl: { envVar: 'EASY_READ_URL', type: 'url', defaultValue: '' },
  signLanguageUrl: { envVar: 'SIGN_LANGUAGE_URL', type: 'url', defaultValue: '' },
  // A link under Authentication in Settings > Account to the mail server's
  // own account page, for 2FA and app passwords (#1570). An http(s) URL or a
  // path on the page's host (/account/). Empty hides it.
  accountManagementUrl: { envVar: 'ACCOUNT_MANAGEMENT_URL', type: 'string', defaultValue: '' },
  accountManagementLabel: { envVar: 'ACCOUNT_MANAGEMENT_LABEL', type: 'string', defaultValue: '' },
  // Login header customization. The logo box is otherwise a fixed 64×64
  // (w-16/h-16), which fits a wide wordmark to ~13px tall; set a max height
  // and/or width (any CSS length, e.g. "230px" or "3rem") to size it. The
  // heading ({appName}) and subtitle can be hidden when the logo already
  // reads as the brand (e.g. a wordmark) and they'd be redundant.
  loginLogoMaxHeight: { envVar: 'LOGIN_LOGO_MAX_HEIGHT', type: 'string', defaultValue: '' },
  loginLogoMaxWidth: { envVar: 'LOGIN_LOGO_MAX_WIDTH', type: 'string', defaultValue: '' },
  // The login page's layout and background (lib/login-backdrop.ts): the form
  // in a card in the middle, or in a panel at the side with the background
  // filling the rest. The dark image falls back to the light one. Dim is a
  // percentage (0-80), blur a radius in px (0-24).
  loginLayout: { envVar: 'LOGIN_LAYOUT', type: 'enum', defaultValue: 'centered', enumValues: ['centered', 'split'] },
  loginBackgroundLightUrl: { envVar: 'LOGIN_BACKGROUND_LIGHT_URL', type: 'url', defaultValue: '' },
  loginBackgroundDarkUrl: { envVar: 'LOGIN_BACKGROUND_DARK_URL', type: 'url', defaultValue: '' },
  loginBackgroundDim: { envVar: 'LOGIN_BACKGROUND_DIM', type: 'string', defaultValue: '' },
  loginBackgroundBlur: { envVar: 'LOGIN_BACKGROUND_BLUR', type: 'string', defaultValue: '' },
  // Font files on this site that themes can name by family (#1277): a JSON
  // list of { family, src, weight?, style?, unicodeRange? }. The root layout
  // writes their @font-face rules (lib/theme-fonts.ts); theme CSS itself still
  // can't load files.
  themeFonts: { envVar: 'THEME_FONTS', type: 'json', defaultValue: [] },
  loginShowHeading: { envVar: 'LOGIN_SHOW_HEADING', type: 'boolean', defaultValue: true },
  loginShowSubtitle: { envVar: 'LOGIN_SHOW_SUBTITLE', type: 'boolean', defaultValue: true },
  // Hide the manual "I have a 2FA code" toggle on the login form. Deployments
  // that delegate auth to an external directory (LDAP/OIDC) where 2FA lives in
  // the IdP have no server-side TOTP, so the toggle only leads to a failed
  // login. Server-required TOTP (totp_required) still shows regardless.
  loginShowTotp: { envVar: 'LOGIN_SHOW_TOTP', type: 'boolean', defaultValue: true },
  // Offer signing in with an access token (Bearer auth) instead of a
  // password. For JMAP servers that hand out API tokens, such as Fastmail,
  // whose API accepts no passwords at all.
  loginShowTokenLogin: { envVar: 'LOGIN_SHOW_TOKEN_LOGIN', type: 'boolean', defaultValue: false },
  // The desktop app's "Sign in with your browser". Turn off on a terminal server: another
  // user there can bind a loopback port and send a link that asks for someone's sign-in.
  desktopBrowserSignIn: { envVar: 'DESKTOP_BROWSER_SIGN_IN', type: 'boolean', defaultValue: true },
  // Show the "Remember me" box on the login form. Off (the default) remembers
  // every sign-in, as long as a SESSION_SECRET makes that possible.
  loginShowRememberMe: { envVar: 'LOGIN_SHOW_REMEMBER_ME', type: 'boolean', defaultValue: false },
  // A sign-in made with "Remember me" unticked lasts until the browser closes
  // (session cookies) instead of ending at the next reload or new tab. Needs
  // SESSION_SECRET, like remembering does.
  browserSessionSignIn: { envVar: 'BROWSER_SESSION_SIGN_IN', type: 'boolean', defaultValue: false },
  oauthEnabled: { envVar: 'OAUTH_ENABLED', type: 'boolean', defaultValue: false },
  oauthOnly: { envVar: 'OAUTH_ONLY', type: 'boolean', defaultValue: false },
  // With OAUTH_ONLY, keep a demoted "Sign in with a password" link on the
  // SSO-only login card and allow password sign-in at the API, for
  // deployments whose provider accounts also have local passwords.
  oauthPasswordFallbackEnabled: { envVar: 'OAUTH_PASSWORD_FALLBACK_ENABLED', type: 'boolean', defaultValue: false },
  oauthClientId: { envVar: 'OAUTH_CLIENT_ID', type: 'string', defaultValue: '' },
  oauthClientSecret: { envVar: 'OAUTH_CLIENT_SECRET', fileEnvVar: 'OAUTH_CLIENT_SECRET_FILE', fileKey: "oauthClientSecretFile", type: 'string', defaultValue: '' },
  // How the client secret goes to the provider: in the header, in the form
  // body, or by what the provider announces (lib/oauth/client-auth.ts).
  // JMAP_SERVERS entries with a secret of their own set their own
  // oauth.tokenAuthMethod.
  oauthTokenAuthMethod: { envVar: 'OAUTH_TOKEN_ENDPOINT_AUTH_METHOD', type: 'enum', defaultValue: 'auto', enumValues: [...TOKEN_AUTH_METHODS] },
  oauthIssuerUrl: { envVar: 'OAUTH_ISSUER_URL', type: 'url', defaultValue: '' },
  // Overrides only the user-facing authorize endpoint. Discovery, token exchange
  // and refresh continue to use the canonical OAUTH_ISSUER_URL. Lets a per-brand
  // authorize host front a single canonical issuer. Empty = use the discovered
  // authorization_endpoint.
  oauthAuthorizeUrl: { envVar: 'OAUTH_AUTHORIZE_URL', type: 'url', defaultValue: '' },
  oauthScopes: { envVar: 'OAUTH_SCOPES', type: 'string', defaultValue: '' },
  // RFC 8707 resource indicator added to the authorization request, so a
  // provider that issues tokens per API sets the mail server as audience
  // (#1461). Like the issuer it belongs to the global provider and is not
  // sent for a server entry. Must be an absolute URI without a fragment.
  oauthResource: { envVar: 'OAUTH_RESOURCE', type: 'string', defaultValue: '' },
  oauthExtraScopes: { envVar: 'OAUTH_EXTRA_SCOPES', type: 'string', defaultValue: '' },
  oauthAllowPrivateEndpoints: { envVar: 'OAUTH_ALLOW_PRIVATE_ENDPOINTS', type: 'boolean', defaultValue: false },
  // Signing out of an SSO account also ends the identity provider's session
  // through its end_session_endpoint (#905). Off keeps the provider signed in,
  // for providers shared with other apps that should stay signed in.
  oauthEndSession: { envVar: 'OAUTH_END_SESSION', type: 'boolean', defaultValue: true },
  // Signing out revokes the refresh token at the provider's revocation
  // endpoint. Off only drops it from the browser, so the provider keeps the
  // grant: Stalwart 1.0 then skips the consent screen on the next sign-in
  // (#1388), and the token stays valid at the provider until it expires.
  oauthRevokeOnSignOut: { envVar: 'OAUTH_REVOKE_ON_SIGN_OUT', type: 'boolean', defaultValue: true },
  // The provider's logout URL, for providers whose discovery document has no
  // end_session_endpoint (#1279). Used instead of the discovered one when set.
  // Applies to the global provider only; JMAP_SERVERS entries set their own
  // oauth.endSessionUrl.
  oauthEndSessionUrl: { envVar: 'OAUTH_END_SESSION_URL', type: 'url', defaultValue: '' },
  // Where the provider sends the browser after ending its session. Must be
  // registered with the provider as a post-logout redirect URI. Empty = none
  // is sent and the provider shows its own signed-out page.
  oauthPostLogoutRedirectUri: { envVar: 'OAUTH_POST_LOGOUT_REDIRECT_URI', type: 'url', defaultValue: '' },
  allowCustomJmapEndpoint: { envVar: 'ALLOW_CUSTOM_JMAP_ENDPOINT', type: 'boolean', defaultValue: false },
  // What being a Stalwart admin grants inside the Bulwark admin dashboard (#870).
  //   auto     - Stalwart admins see the shield and are signed into /admin
  //              without the Bulwark admin password (legacy behaviour).
  //   password - Stalwart admins see the shield, but must enter the Bulwark
  //              admin password like everyone else.
  //   off      - Stalwart admin status is ignored; /admin is reachable only
  //              via /admin/login with the Bulwark admin password.
  // "password" and "off" require an admin password to be configured, or the
  // dashboard would become unreachable.
  stalwartAdminAccess: { envVar: 'STALWART_ADMIN_ACCESS', type: 'enum', defaultValue: 'auto', enumValues: ['auto', 'password', 'off'] },
  // Mail accounts, each on one configured server, that get what a Stalwart
  // superuser gets under stalwartAdminAccess: [{ serverUrl, account }]. Set
  // only in the dashboard, so it has no environment variable
  // (lib/admin/admin-accounts.ts).
  adminAccounts: { type: 'json', defaultValue: [] },
  // Groups at the identity provider whose members get what a Stalwart
  // superuser gets under stalwartAdminAccess, as a JSON list of names
  // (["mail-admins"]). Read from the claim named in adminGroupsClaim of the
  // provider's userinfo answer (lib/admin/admin-groups.ts).
  adminGroups: { envVar: 'ADMIN_GROUPS', type: 'json', defaultValue: [] },
  adminGroupsClaim: { envVar: 'ADMIN_GROUPS_CLAIM', type: 'string', defaultValue: 'groups' },
  // Whether the shared admin password still opens the dashboard. Off leaves
  // the mail accounts above as the only way in, so every admin session
  // carries a name. ADMIN_PASSWORD_LOGIN=true in the environment wins over
  // the dashboard's setting, as the way back in (lib/admin/sign-in-options.ts).
  adminPasswordLogin: { envVar: 'ADMIN_PASSWORD_LOGIN', type: 'boolean', defaultValue: true },
  jmapServers: { envVar: 'JMAP_SERVERS', type: 'json', defaultValue: [] },
  jmapServerAutoPickByDomain: { envVar: 'JMAP_SERVER_AUTO_PICK_BY_DOMAIN', type: 'boolean', defaultValue: false },
  domainBranding: { envVar: 'DOMAIN_BRANDING', type: 'json', defaultValue: [] },
  autoSsoEnabled: { envVar: 'AUTO_SSO_ENABLED', type: 'boolean', defaultValue: false },
  cookieSameSite: { envVar: 'COOKIE_SAME_SITE', type: 'enum', defaultValue: 'lax', enumValues: ['lax', 'strict', 'none'] },
  allowedFrameAncestors: { envVar: 'ALLOWED_FRAME_ANCESTORS', type: 'string', defaultValue: '' },
  // One DNS label (for example "plugins"). When set, privileged plugin frames
  // load from <label>.<webmail host> instead of the webmail's own origin, so
  // the webmail's scripts and a privileged plugin cannot reach into each
  // other. That host name must reach this same server. Empty = off
  // (lib/plugin-sandbox/frame-origin.ts).
  pluginFrameSubdomain: { envVar: 'PLUGIN_FRAME_SUBDOMAIN', type: 'string', defaultValue: '' },
  parentOrigin: { envVar: 'NEXT_PUBLIC_PARENT_ORIGIN', type: 'string', defaultValue: '' },
  settingsSyncEnabled: { envVar: 'SETTINGS_SYNC_ENABLED', type: 'boolean', defaultValue: false },
  // Guest scheduling in the calendar. Both serve pages to people without an
  // account, so they stay off until an admin turns them on.
  meetingPollsEnabled: { envVar: 'MEETING_POLLS_ENABLED', type: 'boolean', defaultValue: false },
  bookingPagesEnabled: { envVar: 'BOOKING_PAGES_ENABLED', type: 'boolean', defaultValue: false },
  logFormat: { envVar: 'LOG_FORMAT', type: 'enum', defaultValue: 'text', enumValues: ['text', 'json'] },
  logLevel: { envVar: 'LOG_LEVEL', type: 'enum', defaultValue: 'info', enumValues: ['error', 'warn', 'info', 'debug'] },
  // Error reporting to a Sentry-protocol tracker (Bugsink, GlitchTip,
  // Sentry), off while empty. The DSN is public by design: browsers get it.
  // https://bulwarkmail.org/docs/deployment/monitoring
  errorReportingDsn: { envVar: 'ERROR_REPORTING_DSN', fileEnvVar: 'ERROR_REPORTING_DSN_FILE', fileKey: 'errorReportingDsnFile', type: 'string', defaultValue: '' },
  errorReportingSampleRate: { envVar: 'ERROR_REPORTING_SAMPLE_RATE', type: 'string', defaultValue: '1' },
  errorReportingEnvironment: { envVar: 'ERROR_REPORTING_ENVIRONMENT', type: 'string', defaultValue: 'production' },
  sessionSecret: { envVar: 'SESSION_SECRET', fileEnvVar: 'SESSION_SECRET_FILE', fileKey: "sessionSecretFile", type: 'string', defaultValue: '' },
  // Shared with a legacy-proxy's LOGIN_GRANT_SECRET: signs the login grant a
  // server entry marked extraAccountOnly gets (#1687, lib/auth/extra-account.ts).
  loginGrantSecret: { envVar: 'LOGIN_GRANT_SECRET', fileEnvVar: 'LOGIN_GRANT_SECRET_FILE', fileKey: 'loginGrantSecretFile', type: 'string', defaultValue: '' },
  extensionDirectoryUrl: { envVar: 'EXTENSION_DIRECTORY_URL', type: 'url', defaultValue: 'https://extensions.bulwarkmail.org' },
  // Root keys a self-hosted extension directory signs its keyring with,
  // comma-separated: base64 raw Ed25519, or mldsa65-ed25519:<base64> for a
  // post-quantum root, which holds the directory to post-quantum signatures.
  // The official directory's are built in (lib/admin/directory-keys.ts); with
  // none known, marketplace bundles are installed without a signature check.
  extensionDirectoryRootKeys: { envVar: 'EXTENSION_DIRECTORY_ROOT_KEYS', type: 'string', defaultValue: '' },
  // "Require post-quantum signatures": whether a self-hosted directory with
  // only Ed25519 root keys is refused. 'auto' is off before 2030-01-01 and on
  // from then (lib/admin/directory-keys.ts requirePostQuantumSignatures).
  extensionDirectoryRequirePostQuantum: { envVar: 'EXTENSION_DIRECTORY_REQUIRE_POST_QUANTUM', type: 'enum', defaultValue: 'auto', enumValues: ['auto', 'on', 'off'] },
  // 'beta' also offers pre-release versions from the marketplace.
  extensionDirectoryChannel: { envVar: 'EXTENSION_DIRECTORY_CHANNEL', type: 'enum', defaultValue: 'stable', enumValues: ['stable', 'beta'] },
  // Connector links (connector.bulwarkmail.org): docs and the extension
  // directory link to a destination, and the reader's own browser resolves it
  // to their instance. `connectorEnabled` switches off the
  // /api/connector/capabilities endpoint a connector probes, for deployments
  // that would rather not answer it. There is no setting for the connector's
  // address: the instance never builds a connector link, it only answers the
  // probe and opens /connector/<target>.
  connectorEnabled: { envVar: 'CONNECTOR_ENABLED', type: 'boolean', defaultValue: true },
  // Fail-closed "no third-party traffic" mode (#903): every built-in outside
  // host in lib/outgoing-hosts.ts is off (telemetry, version check, the
  // built-in push relay, the official extension directory, the connector,
  // sender favicons, maps links, WKD) and plugins that declare
  // network access don't run. Instance-wide on purpose. An env "on" can't be
  // switched off in the admin panel (lib/admin/third-party-mode.ts).
  noThirdPartyTraffic: { envVar: 'NO_THIRD_PARTY_TRAFFIC', type: 'boolean', defaultValue: false },
  // BIMI sender logos (/api/bimi). Off shows a logo whose only backing is the
  // sender's DNS record and an enforcing DMARC policy; on also requires a
  // valid Verified Mark or Common Mark Certificate, as Gmail and Apple Mail do.
  bimiRequireCertificate: { envVar: 'BIMI_REQUIRE_CERTIFICATE', type: 'boolean', defaultValue: false },
  // Hostnames, comma-separated, whose Authentication-Results the sender check
  // acts on besides the receiving Stalwart's (lib/trusted-authserv.ts): other
  // JMAP servers, mailboxes behind legacy-proxy, a filtering gateway. Exact
  // match, no wildcards. Empty = only the receiving Stalwart's (#1740).
  trustedAuthservIds: { envVar: 'TRUSTED_AUTHSERV_IDS', type: 'string', defaultValue: '' },
  // Show the spam score and AI verdict from the headers Stalwart writes below
  // its own Received line. Off: a user of the same server can forge them (#2260).
  stalwartSpamHeaders: { envVar: 'STALWART_SPAM_HEADERS', type: 'boolean', defaultValue: false },
  // WOPI document editing (#425). `wopiClientUrl` is the editor's base URL
  // (Collabora Online / OnlyOffice / EuroOffice, ...); discovery is fetched
  // from `<url>/hosting/discovery` unless the URL already carries a path.
  // Empty = feature off.
  wopiClientUrl: { envVar: 'WOPI_CLIENT_URL', type: 'url', defaultValue: '' },
  // How the WOPI editor reaches this webmail (WOPISrc base). Empty = the
  // origin the browser uses; set it when the editor sees a different host
  // than the browser (docker networks, split DNS). The base path of a
  // sub-path install is added to a bare origin (#1130).
  wopiHostUrl: { envVar: 'WOPI_HOST_URL', type: 'url', defaultValue: '' },
  // "New file" formats (#1393). Empty = every format the editor can edit and
  // a blank template exists for; otherwise a comma-separated list of
  // extensions. `wopiTemplateDir` is a server directory whose `new.<ext>`
  // files replace the shipped blank templates or add formats.
  wopiNewFileFormats: { envVar: 'WOPI_NEW_FILE_FORMATS', type: 'string', defaultValue: '' },
  wopiTemplateDir: { envVar: 'WOPI_TEMPLATE_DIR', type: 'string', defaultValue: '' },
};

/** Keys that should never be exposed to the client config endpoint */
export const SENSITIVE_CONFIG_KEYS = new Set(['oauthClientSecret', 'sessionSecret', 'loginGrantSecret']);

/** Admin session cookie name */
export const ADMIN_SESSION_COOKIE = 'admin_session';

/** Default admin session TTL in seconds */
export const DEFAULT_ADMIN_SESSION_TTL = 3600;
