// Host-side "Connect account" requests. A plugin asks to connect one of the
// user-scope credentials its manifest declares (api.proxy.connect); the host
// shows its own dialog naming the plugin and the server, the user types the
// password there, and it goes straight to /api/plugin-secrets. For a
// credential that declares `appPassword` the user only confirms, and the
// server makes an app password. The plugin only learns whether the account
// is connected.

import type { UserCredentialSpec } from '@/lib/plugin-secrets/credentials';
import { apiFetch } from '../browser-navigation';
import { getAccountSlotsActiveFirst, getActiveAccountSlotHeaders } from '../auth/active-account-slot';
import { appLifecycleHooks } from '../plugin-hooks';

export interface ConnectRequest {
  id: string;
  pluginId: string;
  pluginName: string;
  credentialId: string;
  spec: UserCredentialSpec;
  /**
   * `password`: the user types a password or key here.
   * `signin`: only the server is approved here; the plugin then runs a
   * sign-in flow whose answer the proxy captures (Nextcloud Login Flow v2).
   * `appPassword`: the user confirms, the server makes an app password on
   * the mail account they are signed in to.
   */
  mode: 'password' | 'signin' | 'appPassword';
  /** Server address to suggest when the manifest leaves it to the user. */
  suggestedOrigin?: string;
  suggestedUsername?: string;
  resolve: (result: ConnectResult) => void;
}

export type ConnectResult = { connected: boolean; origin?: string };

let current: ConnectRequest | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const l of listeners) {
    try { l(); } catch { /* ignore */ }
  }
}

export function subscribeConnect(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function currentConnect(): ConnectRequest | null {
  return current;
}

// Settings lists a plugin's connected accounts. A connect or disconnect made
// elsewhere (the plugin's own Connect, api.proxy.disconnect, a sign-in flow
// the server finished) redraws that list.
const accountListeners = new Set<(pluginId: string) => void>();
/** What the server said last about each plugin's accounts, to notice a change. */
const seenAccounts = new Map<string, string>();

export function subscribeConnectedAccounts(listener: (pluginId: string) => void): () => void {
  accountListeners.add(listener);
  return () => { accountListeners.delete(listener); };
}

function accountsChanged(pluginId: string): void {
  seenAccounts.delete(pluginId);
  for (const l of accountListeners) {
    try { l(pluginId); } catch { /* ignore */ }
  }
}

export class ConnectBusyError extends Error {
  constructor() {
    super('Another account connection is already open');
  }
}

// Servers the user approved in the host's dialog for a plugin's sign-in flow
// (mode `signin`), per plugin: the plugin opens that server's sign-in page
// next, and other plugins' link checks needn't ask about it again.
const SIGN_IN_APPROVAL_MS = 15 * 60_000;
const approvedSignIns = new Map<string, { origin: string; until: number }>();

/** Whether the user approved `origin` for `pluginId`'s sign-in in the host's dialog in the last 15 minutes. */
export function isApprovedSignInOrigin(pluginId: string, origin: string, now = Date.now()): boolean {
  const entry = approvedSignIns.get(pluginId);
  if (!entry) return false;
  if (entry.until < now) { approvedSignIns.delete(pluginId); return false; }
  return entry.origin === origin;
}

/** Ask the user to connect an account. One request at a time, app-wide. */
export function requestConnect(input: Omit<ConnectRequest, 'id' | 'resolve'>): Promise<ConnectResult> {
  if (current) return Promise.reject(new ConnectBusyError());
  return new Promise<ConnectResult>((resolve) => {
    current = {
      ...input,
      id: Math.random().toString(36).slice(2),
      resolve: (result) => {
        current = null;
        notify();
        if (input.mode === 'signin' && result.origin) {
          let origin: string | null = null;
          try { origin = new URL(result.origin).origin; } catch { /* not an address */ }
          if (origin) approvedSignIns.set(input.pluginId, { origin, until: Date.now() + SIGN_IN_APPROVAL_MS });
        }
        if (result.connected) accountsChanged(input.pluginId);
        resolve(result);
      },
    };
    notify();
  });
}

/** Close an open request of this plugin (it was turned off or removed). */
export function cancelConnectFor(pluginId: string): void {
  approvedSignIns.delete(pluginId);
  if (current?.pluginId === pluginId) current.resolve({ connected: false });
}

export type SaveCredentialInput = {
  pluginId: string;
  credentialId: string;
  label: string;
} & (
  | { origin: string; inject: UserCredentialSpec['inject']; username?: string; secret?: string }
  // The permissions the dialog showed: the server refuses when its manifest lists others.
  | { appPassword: true; permissions: string[] }
);

/** POST to /api/plugin-secrets. Returns an error message, or null. */
export async function saveCredential(input: SaveCredentialInput): Promise<string | null> {
  const res = await apiFetch('/api/plugin-secrets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getActiveAccountSlotHeaders() },
    body: JSON.stringify(input),
  });
  if (res.ok) return null;
  try {
    const body = await res.json() as { error?: string };
    return body.error || `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

/**
 * The user disconnects one of a plugin's accounts (Settings): the plugin
 * hears it first (onDisconnect, with a short budget) while the credential
 * still works, so it can revoke what it made on the other service; then the
 * credential goes, whatever the plugin did.
 */
export async function forgetCredentials(pluginId: string, credentialId: string): Promise<boolean> {
  await appLifecycleHooks.onDisconnect.emitTo(pluginId, { credentialId });
  return deleteCredentials(pluginId, credentialId);
}

/**
 * Remove a plugin's stored credentials (all of them without credentialId),
 * without asking the plugin: it asked itself (api.proxy.disconnect) or is
 * being removed.
 */
export async function deleteCredentials(pluginId: string, credentialId?: string, headers: Record<string, string> = getActiveAccountSlotHeaders()): Promise<boolean> {
  const query = new URLSearchParams({ plugin: pluginId, ...(credentialId ? { credential: credentialId } : {}) });
  try {
    const res = await apiFetch(`/api/plugin-secrets?${query}`, { method: 'DELETE', headers });
    if (res.ok) accountsChanged(pluginId);
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Remove what every login in this browser connected for the plugin: each
 * account has its own credentials on the server. The plugin is gone.
 */
export async function forgetCredentialsOfAllAccounts(pluginId: string): Promise<void> {
  const slots = getAccountSlotsActiveFirst();
  const all = slots.length > 0 ? slots.map((slot) => ({ 'X-JMAP-Cookie-Slot': String(slot) })) : [getActiveAccountSlotHeaders()];
  await Promise.all(all.map((headers) => deleteCredentials(pluginId, undefined, headers)));
}

export interface ConnectedAccount {
  pluginId: string;
  credentialId: string;
  label: string;
  origin: string;
  username?: string;
  connected: boolean;
  updatedAt: string;
}

export async function listConnectedAccounts(pluginId?: string): Promise<ConnectedAccount[]> {
  return (await credentialOverview(pluginId)).credentials;
}

export interface CredentialOverview {
  credentials: ConnectedAccount[];
  admin: { credentialId: string; configured: boolean }[];
  /** Servers of the admin credentials that are set up. For the host page only. */
  adminOrigins: string[];
}

/** The user's connected accounts, and (for one plugin) which admin credentials are set up. */
export async function credentialOverview(pluginId?: string): Promise<CredentialOverview> {
  const query = pluginId ? `?plugin=${encodeURIComponent(pluginId)}` : '';
  try {
    const res = await apiFetch(`/api/plugin-secrets${query}`, { headers: getActiveAccountSlotHeaders() });
    if (!res.ok) return { credentials: [], admin: [], adminOrigins: [] };
    const body = await res.json() as Partial<CredentialOverview>;
    const overview = {
      credentials: Array.isArray(body.credentials) ? body.credentials : [],
      admin: Array.isArray(body.admin) ? body.admin : [],
      adminOrigins: Array.isArray(body.adminOrigins) ? body.adminOrigins.filter((o): o is string => typeof o === 'string') : [],
    };
    if (pluginId) {
      const seen = overview.credentials.map((c) => `${c.credentialId}:${c.connected}:${c.origin}`).sort().join('|');
      const before = seenAccounts.get(pluginId);
      seenAccounts.set(pluginId, seen);
      if (before !== undefined && before !== seen) accountsChanged(pluginId);
    }
    return overview;
  } catch {
    return { credentials: [], admin: [], adminOrigins: [] };
  }
}

/** Normalise what the user typed into an origin, adding https:// if missing. */
export function originFromInput(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}
