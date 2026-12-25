/**
 * The "no third-party traffic" mode (#903) as the browser sees it.
 *
 * The server reads the switch from config (lib/admin/third-party-mode.ts) and
 * hands it to the client through /api/config; Lite reads it from its
 * config.json. fetchConfig() stores it here, and every browser-side switch in
 * lib/outgoing-hosts.ts asks this module, so a component never has to thread
 * the flag through props to stay off an outside host.
 *
 * Fail closed: until the config has been read the state is "unknown", and
 * every blocking helper treats "unknown" like "on". Only a config that says
 * off opens the outside hosts.
 */

import { envConfiguredFaviconUpstream } from './favicon-upstream';

export type ThirdPartyModeState = 'unknown' | 'on' | 'off';

let state: ThirdPartyModeState = 'unknown';
/** Whether the admin configured a favicon upstream of their own (/api/config). */
let customFaviconUpstream = false;

/**
 * The mode the config said on the last visit, so sender icons can be drawn
 * at the first render. It only stands in for 'unknown' and only for the
 * icons, which come through this server's own /api/favicon and /api/bimi
 * (they refuse while the mode is on). Every other host waits for the config.
 */
export const LAST_MODE_KEY = 'bulwark-third-party-mode-v1';
let lastMode: 'on' | 'off' | null | undefined;

function readLastMode(): 'on' | 'off' | null {
  if (lastMode !== undefined) return lastMode;
  lastMode = null;
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(LAST_MODE_KEY);
    if (raw === 'on' || raw === 'off') lastMode = raw;
  } catch {
    // Blocked: nothing remembered.
  }
  return lastMode;
}

function writeLastMode(mode: 'on' | 'off'): void {
  if (lastMode === mode) return;
  lastMode = mode;
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(LAST_MODE_KEY, mode);
  } catch {
    // Full or blocked: the next visit waits for the config.
  }
}
const listeners = new Set<() => void>();

/** NO_THIRD_PARTY_TRAFFIC: true, 1, yes or on (any case) turn it on; anything else is off. */
export function parseNoThirdPartyEnv(value: string | undefined | null): boolean {
  return /^(true|1|yes|on)$/i.test((value ?? '').trim());
}

/** A config value (boolean, or a string as in env) as on or off. */
export function parseNoThirdPartyValue(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  return typeof value === 'string' && parseNoThirdPartyEnv(value);
}

/** Called once the runtime config is known; 'unknown' goes back to the start state. */
export function setNoThirdPartyTraffic(on: boolean | 'unknown'): void {
  const next: ThirdPartyModeState = on === 'unknown' ? 'unknown' : on ? 'on' : 'off';
  const customChanged = next === 'unknown' && customFaviconUpstream;
  if (next !== 'unknown') writeLastMode(next);
  if (next === state && !customChanged) return;
  state = next;
  if (customChanged) customFaviconUpstream = false;
  for (const listener of listeners) listener();
}

/** Whether FAVICON_UPSTREAM_URL points at a host the admin configured. */
export function setCustomFaviconUpstream(on: boolean): void {
  if (on === customFaviconUpstream) return;
  customFaviconUpstream = on;
  for (const listener of listeners) listener();
}

export function customFaviconUpstreamConfigured(): boolean {
  return customFaviconUpstream;
}

export function thirdPartyModeState(): ThirdPartyModeState {
  return state;
}

/** Whether the browser must stay off every built-in outside host: on, or not known yet. */
export function noThirdPartyTraffic(): boolean {
  return state !== 'off';
}

/**
 * Whether sender icons (/api/favicon, /api/bimi) may be asked for: the
 * config says the mode is off, or it hasn't answered yet and said off on the
 * last visit. Nothing remembered stays closed, and once the config answered
 * only the config counts.
 */
export function senderIconsMayLoad(): boolean {
  if (state !== 'unknown') return state === 'off';
  return readLastMode() === 'off';
}

/**
 * Whether sender favicons (/api/favicon) may be asked for. In the mode they
 * stay available when an admin configured a favicon upstream of their own:
 * the request then goes to this server, which contacts the host the admin
 * set, like the LibreTranslate host. BIMI logos still use senderIconsMayLoad.
 */
export function senderFaviconMayLoad(): boolean {
  if (state === 'on' && (customFaviconUpstream || envConfiguredFaviconUpstream() !== null)) return true;
  return senderIconsMayLoad();
}

/** For useSyncExternalStore (hooks/use-third-party-mode.ts). */
export function subscribeThirdPartyMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
