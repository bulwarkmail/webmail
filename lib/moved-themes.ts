import type { SettingsPolicy } from './admin/types';

/**
 * Themes that were built in up to 1.26 and are packages of the extension
 * directory now, by their old id. Whoever had one keeps the pick: it waits
 * under the package's id and applies once the package is installed.
 */
const MOVED_THEMES: Readonly<Record<string, string>> = {
  'builtin-nord': 'nord',
  'builtin-catppuccin': 'catppuccin',
  'builtin-solarized': 'solarized',
  'builtin-roundcube-elastic': 'roundcube-elastic',
};

/** The id a theme has today. */
export function currentThemeId<T extends string | null>(id: T): T | string {
  return id !== null && Object.hasOwn(MOVED_THEMES, id) ? MOVED_THEMES[id] : id;
}

/** Entries kept by theme id, under the ids of today. What is already there under the new id wins. */
export function withCurrentThemeIds<T>(byTheme: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [id, value] of Object.entries(byTheme)) {
    const current = currentThemeId(id);
    if (current === id || !Object.hasOwn(byTheme, current)) out[current] = value;
  }
  return out;
}

/** The default and the forced themes of a policy under the ids of today. */
export function movePolicyThemes(policy: SettingsPolicy): void {
  policy.themePolicy.defaultThemeId = currentThemeId(policy.themePolicy.defaultThemeId);
  if (Array.isArray(policy.forceEnabledThemes)) policy.forceEnabledThemes = [...new Set(policy.forceEnabledThemes.map(currentThemeId))];
}
