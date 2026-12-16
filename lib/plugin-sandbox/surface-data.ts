// The checks every host-drawn data surface runs on what a plugin hands over
// (reader notices, sidebar rows, detail rows, keyword badges): plain text of
// bounded length with control and bidi-override characters removed, ids of a
// fixed shape, icon names and tones from a fixed list. Nothing a plugin sends
// is drawn as HTML, a class, a style or a colour of its own: the host turns a
// tone into its own classes and an icon name into one of its icons.

import { PLUGIN_ICON_RE } from './actions';
import { knownPlugins } from './known-plugins';

/** The tones a plugin may give: the host maps each to its own colours. */
export const PLUGIN_TONES = ['neutral', 'info', 'success', 'warning', 'danger'] as const;
export type PluginTone = (typeof PLUGIN_TONES)[number];

/** An id as plugins give one for a notice, a row or an action. */
export const SURFACE_ID_RE = /^[a-z0-9][a-z0-9-_.:]{0,63}$/i;

// Control characters (newlines too unless allowed), and the bidi overrides
// and isolates a text could use to make itself read as something else.
// eslint-disable-next-line no-control-regex -- removing control characters is the point
const LINE_STRIP = /[\u0000-\u001f\u007f‪-‮⁦-⁩]+/g;
// eslint-disable-next-line no-control-regex -- as above, but newlines stay
const TEXT_STRIP = /[\u0000-\u0009\u000b-\u001f\u007f‪-‮⁦-⁩]+/g;

/**
 * A plugin's text as the host draws it: a string cut to `max` characters,
 * one line unless `multiline` (then at most `maxLines` lines, runs of blank
 * lines folded into one). Undefined for anything else or nothing left.
 */
export function surfaceText(value: unknown, max: number, opts: { multiline?: boolean; maxLines?: number } = {}): string | undefined {
  if (typeof value !== 'string') return undefined;
  let text: string;
  if (opts.multiline) {
    const lines = value.replace(/\r\n?/g, '\n').replace(TEXT_STRIP, ' ').split('\n').map((l) => l.trim());
    const kept: string[] = [];
    for (const line of lines) {
      if (!line && (kept.length === 0 || kept[kept.length - 1] === '')) continue;
      kept.push(line);
    }
    while (kept.length && kept[kept.length - 1] === '') kept.pop();
    text = kept.slice(0, opts.maxLines ?? 20).join('\n');
  } else {
    text = value.replace(LINE_STRIP, ' ').replace(/\s+/g, ' ').trim();
  }
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** A tone the host knows, or the fallback. */
export function surfaceTone(value: unknown, fallback: PluginTone = 'neutral'): PluginTone {
  return (PLUGIN_TONES as readonly unknown[]).includes(value) ? value as PluginTone : fallback;
}

/** An icon name the host looks up among its own icons, or undefined. */
export function surfaceIcon(value: unknown): string | undefined {
  return typeof value === 'string' && PLUGIN_ICON_RE.test(value) ? value : undefined;
}

/** An id of the right shape, or undefined. */
export function surfaceId(value: unknown): string | undefined {
  return typeof value === 'string' && SURFACE_ID_RE.test(value) ? value : undefined;
}

/** A link a plugin may put on a row: http or https only, at most 2000 characters. */
export function surfaceLink(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2000) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One ask per message at a time, for the surfaces the reader asks plugins
 * about (notices, detail rows). An ask that comes while one for the same
 * message runs (the body and headers arrived, a plugin started) is held and
 * made once the running one is done, with the message as it is then: the
 * view the plugins answer last is the newest one. `start` makes the ask and
 * returns what it waits for; an empty list ends it at once.
 */
export function messageAsks(): { ask(key: string, start: () => readonly Promise<unknown>[]): void; clear(): void } {
  const running = new Set<string>();
  const held = new Map<string, () => readonly Promise<unknown>[]>();
  function ask(key: string, start: () => readonly Promise<unknown>[]): void {
    if (running.has(key)) {
      held.set(key, start);
      return;
    }
    running.add(key);
    const waits = start();
    const done = () => {
      running.delete(key);
      const next = held.get(key);
      if (next) {
        held.delete(key);
        ask(key, next);
      }
    };
    if (waits.length === 0) done();
    else void Promise.allSettled(waits).then(done);
  }
  return { ask, clear: () => { running.clear(); held.clear(); } };
}

/**
 * Whether what a plugin gave a data surface should go because the plugin
 * stopped. A plugin gives its rows and badges in activate(), before the host
 * lists it as running, so "not running" alone is not enough: what goes is
 * what a plugin gave that ran and then stopped, or that is no longer on.
 * `running` says whether it runs now; `seen` keeps the plugins seen running.
 */
export function pluginGone(pluginId: string, running: boolean, seen: Set<string>): boolean {
  if (running) {
    seen.add(pluginId);
    return false;
  }
  if (seen.delete(pluginId)) return true;
  const known = knownPlugins().find((p) => p.id === pluginId);
  // Turned on and not failed: still starting.
  return !known || !known.enabled || known.status === 'error' || known.status === 'disabled';
}

/** Text classes per tone, for text drawn in a tone (detail values, badges). */
export const TONE_TEXT_CLASS: Record<PluginTone, string> = {
  neutral: 'text-muted-foreground',
  info: 'text-info',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-destructive',
};
