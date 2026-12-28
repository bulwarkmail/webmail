import type { SettingsPolicy, ThemePolicy } from './admin/types';

/**
 * Themes that were built in up to 1.26 and are packages of the extension
 * directory now, by their old id. Whoever had one keeps the pick: it waits
 * under the package's id and applies once the package is installed.
 */
const MOVED_THEMES: Readonly<Record<string, { id: string; name: string }>> = {
  'builtin-nord': { id: 'nord', name: 'Nord' },
  'builtin-catppuccin': { id: 'catppuccin', name: 'Catppuccin' },
  'builtin-solarized': { id: 'solarized', name: 'Solarized' },
  'builtin-roundcube-elastic': { id: 'roundcube-elastic', name: 'Roundcube Elastic' },
};

/** The id a theme has today. */
export function currentThemeId<T extends string | null>(id: T): T | string {
  return id !== null && Object.hasOwn(MOVED_THEMES, id) ? MOVED_THEMES[id].id : id;
}

/** The name of a theme that moved, by the id of its package. Null for any other. */
export function movedThemeName(id: string | null): string | null {
  return Object.values(MOVED_THEMES).find((theme) => theme.id === id)?.name ?? null;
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

/** A theme policy under the ids of today: the default, and a built-in theme that wasn't offered isn't offered as a package either. */
export function currentThemePolicy(policy: ThemePolicy): ThemePolicy {
  const disabled = Array.isArray(policy.disabledBuiltinThemes) ? policy.disabledBuiltinThemes : [];
  const moved = disabled.filter((id) => currentThemeId(id) !== id);
  return {
    ...policy,
    defaultThemeId: currentThemeId(policy.defaultThemeId),
    ...(moved.length > 0 ? {
      disabledBuiltinThemes: disabled.filter((id) => !moved.includes(id)),
      disabledThemes: [...new Set([...(policy.disabledThemes ?? []), ...moved.map(currentThemeId)])],
    } : {}),
  };
}

/** The themes a policy names, under the ids of today. */
export function movePolicyThemes(policy: SettingsPolicy): void {
  policy.themePolicy = currentThemePolicy(policy.themePolicy);
  if (Array.isArray(policy.forceEnabledThemes)) policy.forceEnabledThemes = [...new Set(policy.forceEnabledThemes.map(currentThemeId))];
}
