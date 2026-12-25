/**
 * The admin panel's pages and their URLs.
 *
 * Every page lives at `/admin/<id>`; plugins, themes and the marketplace
 * have a detail page below it (`/admin/plugins/<pluginId>`). The whole tree
 * is one Next route (app/(main)/admin/[[...segments]]) and switching pages
 * goes through history.pushState, so the sidebar never starts a route
 * transition - the same way the user settings keep their permalinks (#733).
 *
 * This module is plain data: the connector registry imports it on the
 * server, so no React in here. Icons live in the shell.
 */

export const ADMIN_PAGE_IDS = [
  'settings',
  'auth',
  'branding',
  'policy',
  'organisation',
  'org-signatures',
  'org-templates',
  'org-security',
  'org-sharing',
  'org-labels',
  'org-proofreading',
  'org-team-mailboxes',
  'org-calendars',
  'org-notices',
  'org-devices',
  'plugins',
  'themes',
  'marketplace',
  'version',
  'license',
  'telemetry',
  'monitoring',
  'logs',
] as const;

export type AdminPageId = typeof ADMIN_PAGE_IDS[number];

export function isAdminPageId(value: string | null | undefined): value is AdminPageId {
  return typeof value === 'string' && (ADMIN_PAGE_IDS as readonly string[]).includes(value);
}

/** `top` has no heading in the sidebar; the others do. */
export type AdminPageGroup = 'top' | 'organisation' | 'extensions' | 'system';

export interface AdminSectionDef {
  /**
   * The `id` the page gives its SettingsSection, for jump links and search.
   * Its title is admin.nav.sections.<page>.<id> in the catalog, which
   * the page heading uses too (components/admin/admin-nav-text.ts).
   */
  id: string;
  /** Extra words the sidebar search matches, besides the title. English in every language, like the terms admins look up. */
  keywords?: string;
}

/**
 * A page of the panel. Its name and the line under its title are
 * admin.nav.labels.<id> and admin.nav.descriptions.<id> in the catalog.
 */
export interface AdminPageDef {
  id: AdminPageId;
  group: AdminPageGroup;
  /** Words the sidebar search matches, besides the label and the sections. */
  keywords: string;
  sections: readonly AdminSectionDef[];
  /** Whether `/admin/<id>/<detail>` opens a detail page. */
  hasDetail?: boolean;
}

export const ADMIN_PAGES: readonly AdminPageDef[] = [
  {
    id: 'settings',
    group: 'top',
    keywords: 'settings application name jmap server url demo mode stalwart features search engine indexing imap smtp dovecot mail proxy',
    sections: [
      { id: 'general', keywords: 'app name jmap url internal url docker container custom endpoint demo mode stalwart indexing' },
      { id: 'login', keywords: 'version 2fa totp code access token remember me heading subtitle' },
      { id: 'servers', keywords: 'multi server domain auto pick list' },
      { id: 'wopi', keywords: 'wopi collabora onlyoffice office files host url' },
      { id: 'scheduling', keywords: 'meeting polls booking pages appointments guests vote calendar doodle' },
      { id: 'bimi', keywords: 'bimi vmc cmc mark certificate sender logo icon dmarc' },
      { id: 'sender-check', keywords: 'trusted mail servers authserv authentication results unverified sender gateway spf dkim dmarc legacy proxy gmail' },
      { id: 'logging', keywords: 'log level format json text debug' },
      { id: 'sync', keywords: 'session secret devices' },
    ],
  },
  {
    id: 'auth',
    group: 'top',
    keywords: 'login password oidc openid',
    sections: [
      { id: 'oauth', keywords: 'client id secret issuer scopes private endpoints auto configure stalwart' },
      { id: 'sso', keywords: 'auto sso redirect end session logout provider post-logout' },
      { id: 'admin-access', keywords: 'stalwart admin dashboard password automatic additional admin accounts mail accounts list' },
      { id: 'session', keywords: 'cookie samesite frame ancestors parent origin embed' },
    ],
  },
  {
    id: 'branding',
    group: 'top',
    keywords: 'logo favicon icon company imprint privacy website domain',
    sections: [
      { id: 'scope', keywords: 'domain host wildcard default' },
      { id: 'images', keywords: 'favicon app logo login logo light dark upload' },
      { id: 'fonts', keywords: 'font face typeface family woff woff2 ttf otf theme' },
      { id: 'pwa', keywords: 'pwa icon screenshot short name description theme colour background colour install' },
      { id: 'company', keywords: 'company name imprint privacy policy website url' },
    ],
  },
  {
    id: 'policy',
    group: 'organisation',
    keywords: 'user policy features gates restrictions lock hide users defaults presets scope domain group',
    sections: [
      { id: 'features', keywords: 'calendar contacts files smime templates keywords sidebar apps unified mailbox archive custom from debug export' },
      { id: 'push-relays', keywords: 'notifications relay url default lock' },
      { id: 'recipient-directory', keywords: 'directory accounts own domains hidden noreply suggestions sharing delegation free busy' },
      { id: 'sidebar-apps', keywords: 'apps rail intranet inline tab icon' },
      { id: 'restrictions', keywords: 'restrict hide lock font size density layout delete action reply mode session timeout notifications debug' },
      { id: 'simulation', keywords: 'simulate simulator dry run preview test user domain group effective source precedence conflict override lock compare unsaved changes' },
    ],
  },
  {
    id: 'organisation',
    group: 'organisation',
    keywords: 'organisation organization scope domain group department customer tenant effective policy export import file json',
    sections: [
      { id: 'scopes', keywords: 'scope domain group add remove order' },
      { id: 'effective', keywords: 'user address lookup applies source' },
      { id: 'policy-file', keywords: 'export import download upload json backup git' },
    ],
  },
  {
    id: 'org-signatures',
    group: 'organisation',
    keywords: 'signature disclaimer footer legal imprint placeholder phone title department lock',
    sections: [
      { id: 'signature', keywords: 'template placeholder name email lock' },
      { id: 'details', keywords: 'phone mobile title department fields' },
      { id: 'disclaimer', keywords: 'footer legal notice confidentiality' },
    ],
  },
  {
    id: 'org-templates',
    group: 'organisation',
    keywords: 'templates library snippets canned responses team personal',
    sections: [
      { id: 'library', keywords: 'templates read-only shared add edit' },
      { id: 'user-templates', keywords: 'personal team group lock hide' },
      { id: 'vacation-templates', keywords: 'vacation away auto reply out of office absence deputy placeholder' },
    ],
  },
  {
    id: 'org-security',
    group: 'organisation',
    keywords: 'security external warning label recipients domains session timeout idle sign out third party traffic privacy',
    sections: [
      { id: 'external', keywords: 'external sender label recipient warning organisation domains contacts' },
      { id: 'data-protection', keywords: 'dlp data loss prevention leak sensitive iban payment card attachment phrase block confirm classification' },
      { id: 'phishing', keywords: 'phishing report spam abuse security desk arf forward' },
      { id: 'sessions', keywords: 'idle timeout maximum length sign out warning' },
      { id: 'third-party', keywords: 'telemetry favicon relay directory outgoing hosts privacy gdpr' },
    ],
  },
  {
    id: 'org-sharing',
    group: 'organisation',
    keywords: 'sharing shared mailbox tags delegate access recover deleted items archive',
    sections: [
      { id: 'shared-tags', keywords: 'tags labels colours group mailbox edit lock' },
      { id: 'delegates', keywords: 'delegate access mail calendar contacts rights read write' },
      { id: 'recovery', keywords: 'recover restore deleted archive enterprise' },
    ],
  },
  {
    id: 'org-labels',
    group: 'organisation',
    keywords: 'classification label sensitivity confidential internal public vs-nfd sio-label header subject prefix required',
    sections: [
      { id: 'labels', keywords: 'labels presets default required header prefix colour' },
    ],
  },
  {
    id: 'org-proofreading',
    group: 'organisation',
    keywords: 'proofreading spelling grammar spell check languagetool writing language mandatory required notice disclaimer',
    sections: [
      { id: 'proofreading', keywords: 'checker plugin required lock language force notice disclaimer wording text' },
    ],
  },
  {
    id: 'org-team-mailboxes',
    group: 'organisation',
    keywords: 'team mailbox group shared info support notes note assign assignment done mention collaborate',
    sections: [
      { id: 'team-mailboxes', keywords: 'notes assignment group shared mailbox' },
    ],
  },
  {
    id: 'org-calendars',
    group: 'organisation',
    keywords: 'calendar ics feed subscription holidays company free busy availability out of office vacation',
    sections: [
      { id: 'company-calendars', keywords: 'ics feed url subscription holidays read-only colour' },
      { id: 'resources', keywords: 'meeting rooms desks resources equipment capacity reservations vehicles booking accessibility' },
      { id: 'free-busy', keywords: 'free busy availability group share find a time' },
      { id: 'out-of-office', keywords: 'vacation away busy block calendar lock' },
    ],
  },
  {
    id: 'org-notices',
    group: 'organisation',
    keywords: 'announcement banner notice maintenance message retention trash junk days',
    sections: [
      { id: 'announcement', keywords: 'banner message severity start end dismiss languages' },
      { id: 'retention', keywords: 'retention days deleted expunge trash junk' },
    ],
  },
  {
    id: 'org-devices',
    group: 'organisation',
    keywords: 'device download export print watermark install pwa push notification offline data loss',
    sections: [
      { id: 'devices', keywords: 'download attachment export print watermark install prompt push sender subject' },
      { id: 'offline', keywords: 'offline cache device keep mail outbox' },
      { id: 'registered', keywords: 'device registry wipe remote lost stolen laptop remove desktop app browser' },
    ],
  },
  {
    id: 'plugins',
    group: 'extensions',
    keywords: 'extensions addons upload zip approve permissions configure force enable always on default off',
    sections: [
      { id: 'policy', keywords: 'plugins enabled master switch user uploads require approval policy' },
      { id: 'approvals', keywords: 'approve deny user uploaded code review' },
      { id: 'installed', keywords: 'enable disable remove roll back configure' },
    ],
    hasDetail: true,
  },
  {
    id: 'themes',
    group: 'extensions',
    keywords: 'colour color mode dark light default upload zip',
    sections: [
      { id: 'installed', keywords: 'enable disable remove roll back' },
      { id: 'policy', keywords: 'themes enabled user uploads default theme colour mode lock' },
      { id: 'offered', keywords: 'built-in themes hide' },
    ],
    hasDetail: true,
  },
  {
    id: 'marketplace',
    group: 'extensions',
    keywords: 'directory install update browse extensions advisories',
    sections: [],
    hasDetail: true,
  },
  {
    id: 'version',
    group: 'system',
    keywords: 'version release upgrade check security advisory automatic updates updater rollback',
    sections: [
      { id: 'status', keywords: 'running latest release severity advisory available update now roll back rollback restart reboot log history' },
      { id: 'updates', keywords: 'automatic updater agent channel stable beta maintenance window time zone security releases os updates reboot' },
      { id: 'schedule', keywords: 'version check hourly last checked next' },
      { id: 'source', keywords: 'endpoint disabled env' },
    ],
  },
  {
    id: 'license',
    group: 'system',
    keywords: 'licence license subscription support contract lts security notices activation code key enterprise supporter',
    sections: [
      { id: 'licence', keywords: 'upload file activation code customer plan status valid until expired hosts replace remove manage subscription' },
      { id: 'users', keywords: 'active accounts 90 days licensed number seats over' },
      { id: 'sync', keywords: 'renewal usage report licence server sync now what is sent' },
      { id: 'notices', keywords: 'security release announcement' },
      { id: 'support', keywords: 'request ticket help response time diagnostics reference' },
    ],
  },
  {
    id: 'telemetry',
    group: 'system',
    keywords: 'telemetry heartbeat anonymous consent privacy',
    sections: [
      { id: 'status', keywords: 'enable disable consent error counts' },
      { id: 'accounts', keywords: 'active total logins' },
      { id: 'endpoint', keywords: 'collector url' },
      { id: 'payload', keywords: 'send now json' },
    ],
  },
  {
    id: 'monitoring',
    group: 'system',
    keywords: 'monitoring errors sentry bugsink glitchtip dsn prometheus metrics health probes tracing opentelemetry otel',
    sections: [
      { id: 'errors', keywords: 'dsn sentry bugsink glitchtip sample rate environment' },
      { id: 'errors-today', keywords: 'count fingerprint top' },
      { id: 'metrics', keywords: 'prometheus scrape token grafana' },
      { id: 'health', keywords: 'liveness readiness probe kubernetes docker storage redis valkey instances replicas' },
      { id: 'tracing', keywords: 'opentelemetry otel otlp jaeger tempo spans traceparent' },
    ],
  },
  {
    id: 'logs',
    group: 'system',
    keywords: 'audit history actions login config policy ip',
    sections: [],
  },
];

const PAGE_BY_ID = new Map(ADMIN_PAGES.map((page) => [page.id, page]));

export function adminPageDef(id: AdminPageId): AdminPageDef {
  return PAGE_BY_ID.get(id)!;
}

export const ADMIN_ROOT = '/admin';

/** Where in the admin panel a pathname points. `page` null is the index. */
export interface AdminLocation {
  page: AdminPageId | null;
  /** The id or slug of a detail page, for pages that have them. */
  detail: string | null;
}

/**
 * Reads the admin location from a pathname (without the base path, as
 * `usePathname()` gives it). Null when the path is not inside /admin.
 * An unknown page name counts as the index rather than a 404: the login and
 * password routes are separate pages (isAdminPanelPath) and never get here.
 */
export function parseAdminPath(pathname: string): AdminLocation | null {
  if (pathname !== ADMIN_ROOT && !pathname.startsWith(`${ADMIN_ROOT}/`)) return null;
  const segments = pathname
    .slice(ADMIN_ROOT.length)
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      try { return decodeURIComponent(segment); } catch { return segment; }
    });
  if (segments.length === 0) return { page: null, detail: null };
  const [first, ...rest] = segments;
  if (!isAdminPageId(first)) return { page: null, detail: null };
  const def = adminPageDef(first);
  const detail = def.hasDetail && rest.length > 0 ? rest.join('/') : null;
  return { page: first, detail };
}

/** Admin pages with a route of their own, outside the panel's one route. */
const SEPARATE_ADMIN_ROUTES = ['/admin/login', '/admin/change-password'];

/**
 * Whether an app-relative path (query and hash allowed) is shown by the
 * panel's one route, so moving there from another such path needs no route
 * transition (navigateAdmin).
 */
export function isAdminPanelPath(path: string): boolean {
  const pathname = path.split(/[?#]/, 1)[0].replace(/\/+$/, '') || '/';
  if (pathname !== ADMIN_ROOT && !pathname.startsWith(`${ADMIN_ROOT}/`)) return false;
  return !SEPARATE_ADMIN_ROUTES.some((route) => pathname === route || pathname.startsWith(`${route}/`));
}

/** The app-relative path of a page, or of one of its detail pages. */
export function adminPath(page?: AdminPageId | null, detail?: string | null): string {
  if (!page) return ADMIN_ROOT;
  const base = `${ADMIN_ROOT}/${page}`;
  return detail ? `${base}/${encodeURIComponent(detail)}` : base;
}
