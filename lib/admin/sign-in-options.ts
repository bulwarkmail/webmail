import { configuredServerUrls, readAdminAccounts } from './admin-accounts';
import { configManager } from './config-manager';
import { grantsAdminAccess, normalizeUrl, parseJmapServers } from './jmap-servers';
import type { StalwartAdminAccessMode } from './stalwart-admin-access';
import { configuredServer } from '@/lib/oauth/sign-in-servers';
import { envFlag } from '@/lib/env-flag';

/*
 * The ways into the admin dashboard that its sign-in page offers: the shared
 * admin password, and signing in to the webmail with an admin's mail account
 * through the identity provider.
 */

/**
 * Whether the admin password still opens the dashboard (`adminPasswordLogin`).
 * Admins who sign in with their mail accounts turn it off, so every session
 * carries a name.
 *
 * `ADMIN_PASSWORD_LOGIN=true` in the environment wins over the dashboard's
 * setting: it is the way back in for an operator whose admin accounts stopped
 * working after the password was turned off.
 */
export function isAdminPasswordLoginOn(): boolean {
  if (envFlag('ADMIN_PASSWORD_LOGIN')) return true;
  return configManager.get<boolean>('adminPasswordLogin', true) !== false;
}

/**
 * Whether signing in with a mail account can open the dashboard at all:
 * only in "auto" mode, and never while users may sign in to servers they
 * type, whose word on who is an admin can't be taken (see /api/admin/auth).
 */
export function mailAccountsOpenDashboard(mode: StalwartAdminAccessMode): boolean {
  return mode === 'auto' && !configManager.get<boolean>('allowCustomJmapEndpoint', false);
}

/**
 * Whether the admin sign-in page offers "Sign in with SSO": a mail account
 * can open the dashboard, and the login page has a provider button for a
 * server that can make someone an admin (the configured server while OAuth
 * is on, or a listed server with a button of its own).
 */
export function isAdminSsoOffered(mode: StalwartAdminAccessMode): boolean {
  if (!mailAccountsOpenDashboard(mode)) return false;
  const oauthOn = configManager.get<boolean>('oauthEnabled', false) === true;
  const own = configuredServer().serverUrl;
  if (oauthOn && own) return true;

  const servers = parseJmapServers(configManager.get<unknown>('jmapServers', []));
  const accounts = readAdminAccounts(
    configManager.get<unknown>('adminAccounts', []),
    configuredServerUrls(configManager.get<unknown>('jmapServerUrl', ''), configManager.get<unknown>('jmapServers', [])),
  );
  return servers.some((server) => {
    if (server.extraAccountOnly) return false;
    if (!oauthOn && !(server.oauth?.clientId && server.oauth.buttonLabel)) return false;
    const url = normalizeUrl(server.url);
    return grantsAdminAccess(server.url, own, servers) || accounts.some((entry) => normalizeUrl(entry.serverUrl) === url);
  });
}

/**
 * Why a change made from a session a mail account opened would shut that
 * account out while no admin password opens the dashboard, or null when it
 * doesn't. The session ends with the change (mailLoginStillAdmin), so nobody
 * could take it back.
 */
export function mailWayInProblem(after: {
  /** `allowCustomJmapEndpoint` after the change. */
  customEndpoints: unknown;
  /** The configured mail servers after the change. */
  serverUrls: string[];
  /** The mail server of the session's account, when the session says. */
  sessionServer?: string;
}): string | null {
  const noPassword = 'No admin password opens this dashboard, so you would lock yourself out.';
  if (after.customEndpoints === true) {
    return `${noPassword} While users may sign in to servers they type, no mail account can open it. Set ADMIN_PASSWORD first.`;
  }
  const { sessionServer } = after;
  if (sessionServer && !after.serverUrls.some((url) => normalizeUrl(url) === sessionServer)) {
    return `${noPassword} Your mail account is on ${sessionServer}, which would no longer be one of the mail servers. Set ADMIN_PASSWORD first.`;
  }
  return null;
}

/** The settings that decide who gets into the dashboard, as a change would leave them. */
export interface WayInAfterChange {
  /** `adminPasswordLogin` after the change. */
  passwordLogin: unknown;
  /** `stalwartAdminAccess` after the change. */
  mode: unknown;
  /** `allowCustomJmapEndpoint` after the change. */
  customEndpoints: unknown;
  /** The change itself turns the admin password off. */
  turningOff: boolean;
  /** The session making the change was opened by a mail account, not the password. */
  byMailAccount: boolean;
}

/**
 * Why a change would leave the dashboard with no way in, or null when it
 * doesn't. With the admin password off, mail accounts are the only way in,
 * so they have to be able to open it: "auto" mode, and no servers that users
 * type. Turning the password off also takes a session a mail account opened,
 * which shows that way in works before the other one closes.
 */
export function wayInProblem(after: WayInAfterChange): string | null {
  if (envFlag('ADMIN_PASSWORD_LOGIN') || after.passwordLogin !== false) return null;
  const stillOff = 'Admin password sign-in is off, so mail accounts are the only way into the dashboard. Turn it back on before changing this.';
  if (after.mode !== 'auto') {
    return after.turningOff
      ? 'Set Stalwart admin accounts to Automatic first: with the admin password off, mail accounts are the only way into the dashboard.'
      : stillOff;
  }
  if (after.customEndpoints === true) {
    return after.turningOff
      ? 'Turn off custom JMAP endpoints first: while users may sign in to servers they type, no mail account can open the dashboard.'
      : stillOff;
  }
  if (after.turningOff && !after.byMailAccount) {
    return 'Sign in to the dashboard with your mail account first, then turn the admin password off. That shows the way in works before this one closes.';
  }
  return null;
}
