import type { AdminPageId } from '@/lib/admin/admin-nav';
import { apiFetch } from '@/lib/browser-navigation';
import { EXPIRY_NOTICE_DAYS, type LicenseAdminStatus } from '@/lib/license/types';
import type { UpdateStatus } from '@/lib/version-check/types';
import { hostOrText } from '@/lib/http-url';
import type { MixedBuild } from '@/lib/installed-build';

/**
 * What the admin sidebar shows next to its entries, and what needs the
 * admin. The panel has no overview page: each fact sits next to the page it
 * belongs to, and /admin opens the first page that needs attention.
 */

/** A config key as GET /api/admin/config answers it; sensitive keys carry `hasValue` instead of `value`. */
type ConfigEntry = { value?: unknown; source?: string; hasValue?: boolean };

export interface AdminStatusData {
  config: Record<string, ConfigEntry> | null;
  /** Domains and groups with their own settings; null when the policy can't be read. */
  scopes: number | null;
  /** The pluginsEnabled gate; null when the policy can't be read. */
  pluginsOn: boolean | null;
  plugins: number | null;
  pendingApprovals: number;
  themes: number | null;
  licence: Pick<LicenseAdminStatus, 'license' | 'invalid' | 'users' | 'sync'> | null;
  telemetryOn: boolean | null;
  /** The Node.js version the server runs on, when it is one with a known security hole. */
  unsafeNode?: string | null;
  /** Both versions, when the program folder holds files of two releases. */
  mixedBuild?: MixedBuild | null;
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    const res = await apiFetch(path);
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

/** Everything the sidebar states and the attention notices are made of, in one go. */
export async function fetchAdminStatus(): Promise<AdminStatusData> {
  const [config, policy, plugins, approvals, themes, licence, telemetry, version] = await Promise.all([
    readJson<Record<string, ConfigEntry>>('/api/admin/config'),
    readJson<{ scopes?: unknown[]; features?: { pluginsEnabled?: boolean } }>('/api/admin/policy'),
    readJson<unknown[]>('/api/admin/plugins'),
    readJson<{ entries?: Array<{ status?: string }> }>('/api/admin/plugin-approvals'),
    readJson<unknown[]>('/api/admin/themes'),
    readJson<LicenseAdminStatus>('/api/admin/license'),
    readJson<{ consent?: string }>('/api/admin/telemetry'),
    readJson<{ unsafeNode?: string | null; mixedBuild?: MixedBuild | null }>('/api/admin/version'),
  ]);
  return {
    config,
    scopes: policy ? (Array.isArray(policy.scopes) ? policy.scopes.length : 0) : null,
    pluginsOn: policy ? policy.features?.pluginsEnabled === true : null,
    plugins: Array.isArray(plugins) ? plugins.length : null,
    pendingApprovals: approvals?.entries?.filter((e) => e.status === 'pending').length ?? 0,
    themes: Array.isArray(themes) ? themes.length : null,
    licence: licence && typeof licence === 'object' && 'users' in licence ? licence : null,
    telemetryOn: telemetry ? telemetry.consent === 'on' : null,
    unsafeNode: version?.unsafeNode ?? null,
    mixedBuild: version?.mixedBuild ?? null,
  };
}

/** admin.shell in the catalog. */
export type Translate = (key: string, values?: Record<string, string | number>) => string;

export type AdminStateTone = 'muted' | 'warning' | 'danger';

/** The short text next to a sidebar entry. */
export interface AdminPageState {
  text: string;
  tone: AdminStateTone;
}

/** Something on a page that needs the admin; the page shows it under its title. */
export interface AdminAttention {
  page: AdminPageId;
  title?: string;
  body: string;
}

function configValue(data: AdminStatusData, key: string): unknown {
  return data.config?.[key]?.value;
}

function jmapServerCount(data: AdminStatusData): number {
  const servers = configValue(data, 'jmapServers');
  return Array.isArray(servers) ? servers.length : 0;
}

/**
 * Nobody can sign in: no JMAP server URL, no list of servers, and no field
 * on the login page to type one in.
 */
function noJmapServer(data: AdminStatusData): boolean {
  if (!data.config) return false;
  const url = configValue(data, 'jmapServerUrl');
  return !(typeof url === 'string' && url.trim()) && jmapServerCount(data) === 0 && configValue(data, 'allowCustomJmapEndpoint') !== true;
}

/**
 * What about an installed licence needs the admin: it expired or is about to
 * (and no renewal is on its way), more users signed in than it covers, or
 * the last sync failed. Null without a licence and when all is well. A
 * licence never switches a feature off, and the line says so.
 */
export function licenceAttention(data: Pick<LicenseAdminStatus, 'license' | 'users' | 'sync'> | null, t: Translate): string | null {
  const license = data?.license;
  if (!data || !license) return null;
  const parts: string[] = [];
  if (license.validity === 'expired') {
    parts.push(t('licence_expired'));
  } else if (license.validity === 'active' && license.daysLeft <= EXPIRY_NOTICE_DAYS && !license.renews) {
    parts.push(t('licence_ends_in', { count: license.daysLeft }));
  }
  if (data.users.over > 0) parts.push(t('licence_over', { count: data.users.over }));
  // A failure from before the sync was switched off is no longer news.
  if (data.sync.enabled && data.sync.lastSyncOk === false) parts.push(t('licence_sync_failed'));
  if (parts.length === 0) return null;
  return t('licence_attention', { parts: parts.join(', ') });
}

/** What needs the admin, in sidebar order. */
export function adminAttention(data: AdminStatusData | null, t: Translate): AdminAttention[] {
  if (!data) return [];
  const list: AdminAttention[] = [];
  if (noJmapServer(data)) {
    list.push({ page: 'settings', title: t('attention_jmap_title'), body: t('attention_jmap_body') });
  }
  if (data.config) {
    // The server redacts the secret; hasValue is false when it is unset or a
    // known placeholder.
    if (!data.config.sessionSecret?.hasValue) list.push({ page: 'auth', body: t('attention_session_secret') });
    const adminPassword = data.config.adminPassword;
    if (adminPassword?.value && adminPassword.source === 'env') list.push({ page: 'auth', body: t('attention_admin_password') });
  }
  if (data.mixedBuild) list.push({ page: 'version', body: t('attention_mixed_build', { ...data.mixedBuild }) });
  if (data.unsafeNode) list.push({ page: 'version', body: t('attention_node', { version: data.unsafeNode }) });
  const licence = licenceAttention(data.licence, t);
  if (licence) list.push({ page: 'license', body: licence });
  return list;
}

/**
 * Where /admin opens: the first page that needs the admin, or else the
 * first page of the panel. Users waiting for a plugin approval and an
 * important update count too, though their pages say so themselves.
 */
export function adminLandingPage(data: AdminStatusData | null, update: UpdateStatus | null, t: Translate): AdminPageId {
  const first = adminAttention(data, t)[0];
  if (first) return first.page;
  if (data && data.pendingApprovals > 0) return 'plugins';
  if (update?.updateAvailable && (update.severity === 'security' || update.severity === 'deprecated')) return 'version';
  return ADMIN_FIRST_PAGE;
}

/** The first page of the panel, where /admin opens when nothing needs the admin. */
export const ADMIN_FIRST_PAGE: AdminPageId = 'settings';

/**
 * The state next to each sidebar entry that has one. `update` is the
 * update check's answer (stores/update-store), null while it is unknown.
 */
export function adminPageStates(data: AdminStatusData | null, update: UpdateStatus | null, t: Translate, tCommon: Translate): Partial<Record<AdminPageId, AdminPageState>> {
  const states: Partial<Record<AdminPageId, AdminPageState>> = {};
  const attention = new Set(adminAttention(data, t).map((a) => a.page));
  const tone = (page: AdminPageId): AdminStateTone => (attention.has(page) ? 'warning' : 'muted');

  if (data?.config) {
    const url = configValue(data, 'jmapServerUrl');
    const servers = jmapServerCount(data);
    if (typeof url === 'string' && url.trim()) states.settings = { text: hostOrText(url.trim()), tone: 'muted' };
    else if (servers > 0) states.settings = { text: t('state_servers', { count: servers }), tone: 'muted' };
    else states.settings = { text: t('state_not_set'), tone: tone('settings') };

    states.auth = { text: configValue(data, 'oauthEnabled') === true ? 'OAuth' : t('state_password'), tone: tone('auth') };
  }

  if (data && data.scopes !== null) {
    states.organisation = { text: data.scopes > 0 ? String(data.scopes) : t('state_none'), tone: 'muted' };
  }

  if (data && data.pendingApprovals > 0) {
    states.plugins = { text: t('state_waiting', { count: data.pendingApprovals }), tone: 'warning' };
  } else if (data && data.pluginsOn === false) {
    // Off for users is a choice; with plugins installed it is worth a look.
    states.plugins = { text: tCommon('off'), tone: data.plugins ? 'warning' : 'muted' };
  } else if (data && data.plugins !== null) {
    states.plugins = { text: String(data.plugins), tone: 'muted' };
  }

  if (data && data.themes !== null) states.themes = { text: String(data.themes), tone: 'muted' };

  if (update && update.severity !== 'unknown') {
    if (update.updateAvailable && update.latest) {
      const important = update.severity === 'security' || update.severity === 'deprecated';
      states.version = { text: t('state_update', { version: update.latest }), tone: important ? 'danger' : 'warning' };
    } else {
      states.version = { text: t('state_up_to_date'), tone: 'muted' };
    }
  }
  if (data?.unsafeNode && states.version?.tone !== 'danger') states.version = { text: `Node.js ${data.unsafeNode}`, tone: 'danger' };

  if (data?.licence) {
    const license = data.licence.license;
    if (data.licence.invalid) states.license = { text: t('state_invalid'), tone: 'warning' };
    else if (!license) states.license = { text: t('state_none'), tone: 'muted' };
    else if (license.validity === 'expired') states.license = { text: t('state_expired'), tone: 'warning' };
    else if (license.validity === 'active' && license.daysLeft <= EXPIRY_NOTICE_DAYS && !license.renews) {
      states.license = { text: t('state_days_left', { count: license.daysLeft }), tone: 'warning' };
    } else {
      states.license = { text: license.plan.charAt(0).toUpperCase() + license.plan.slice(1), tone: tone('license') };
    }
  }

  if (data && data.telemetryOn !== null) states.telemetry = { text: tCommon(data.telemetryOn ? 'on' : 'off'), tone: 'muted' };

  return states;
}
