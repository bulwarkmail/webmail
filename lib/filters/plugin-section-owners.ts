// What a filters save does with each plugin section the script had (see
// lib/sieve/plugin-sections). The generator writes every kept section back
// as it was; right before the onSieveScriptGenerate transform runs, the
// sections whose plugin writes them itself, and those of a plugin the user
// removed, come out:
//
// - The plugin runs (it has a transform handler the circuit breaker has not
//   switched off): its section goes, and whatever its transform puts back
//   is the new one. Nothing put back means the plugin took it out.
// - The plugin was removed in this browser (uninstalled, or the admin took
//   it off the server): its section goes.
// - Anything else stays byte for byte: a plugin that is off, still starting,
//   failed to start, stopped by the server or installed in another browser
//   only, and a hand-written block whose id is no plugin's.

import { filterHooks } from '@/lib/plugin-hooks';
import { pluginErrorTracker } from '@/lib/plugin-hook-bus';
import { knownPlugins, subscribeKnownPlugins } from '@/lib/plugin-sandbox/known-plugins';
import { dropPluginSections } from '@/lib/sieve/plugin-sections';

const REMOVED_KEY = 'bulwark:sieve-removed-plugins';

function readRemoved(): Set<string> {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(REMOVED_KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

function writeRemoved(ids: Set<string>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (ids.size === 0) localStorage.removeItem(REMOVED_KEY);
    else localStorage.setItem(REMOVED_KEY, JSON.stringify([...ids]));
  } catch { /* storage off: a removed plugin's section stays, as for one never seen */ }
}

let seen = new Set(knownPlugins().map((p) => p.id));

/** Note the plugins that left the installed list, and forget those that came back. */
function trackRemovals(): void {
  const now = new Set(knownPlugins().map((p) => p.id));
  const removed = readRemoved();
  let changed = false;
  for (const id of seen) {
    if (!now.has(id) && !removed.has(id)) { removed.add(id); changed = true; }
  }
  for (const id of now) {
    if (removed.delete(id)) changed = true;
  }
  seen = now;
  if (changed) writeRemoved(removed);
}

subscribeKnownPlugins(trackRemovals);

/** Whether the plugin `id` has a transform that will run on this save. */
function writesOwnSection(id: string): boolean {
  return filterHooks.onSieveScriptGenerate.pluginIds().includes(id) && !pluginErrorTracker.isDisabled(id);
}

/** Whether the plugin `id` was removed in this browser and is not installed again. */
function wasRemoved(id: string): boolean {
  return !knownPlugins().some((p) => p.id === id) && readRemoved().has(id);
}

/** `content` without the sections this save must not write back as they were. */
export function dropReplacedSections(content: string): string {
  return dropPluginSections(content, (id) => writesOwnSection(id) || wasRemoved(id));
}
