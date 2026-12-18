// The user's installed plugins as the plugin store has them, for code that
// needs the list without loading the store and everything it imports (the
// composer's proofreading checks which plugins are turned on but not running
// yet). The plugin store keeps it current.

import type { InstalledPlugin } from '../plugin-types';

let plugins: readonly InstalledPlugin[] = [];
let complete = false;
let read = false;
const listeners = new Set<() => void>();

/**
 * `isComplete`: the plugins have started and the server's list was read,
 * so a plugin missing from `next` is one the user doesn't have. Before
 * that, the list is what this browser remembered and may lack the admin's
 * newest plugins or still hold one removed elsewhere.
 */
export function setKnownPlugins(next: readonly InstalledPlugin[], isComplete = complete): void {
  if (next === plugins && isComplete === complete && read) return;
  read = true;
  plugins = next;
  complete = isComplete;
  for (const l of listeners) {
    try { l(); } catch { /* ignore */ }
  }
}

export function knownPlugins(): readonly InstalledPlugin[] {
  return plugins;
}

/**
 * Whether the plugin store has handed over the installed list it keeps in
 * this browser. Before that, an empty `knownPlugins()` says nothing.
 */
export function knownPluginsRead(): boolean {
  return read;
}

/** Whether `knownPlugins()` is the user's list as of this page load (see setKnownPlugins). */
export function knownPluginsComplete(): boolean {
  return complete;
}

export function subscribeKnownPlugins(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
