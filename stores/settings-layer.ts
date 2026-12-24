import type { StateCreator } from 'zustand';
import { LAYOUT_CACHE_KEY } from '@/lib/boot-skeleton/keys';
import { LAYOUT_SETTING_KEYS, readThemeLayout, type LayoutSettingKey, type OwnLayout, type ThemeLayout } from '@/lib/theme-layout';
import { usePolicyStore } from './policy-store';
import { currentThemes, whenThemesLoad } from './theme-source';
import type { SettingsState } from './settings-state';

/**
 * The layer a theme's `layout` block puts over the settings. What a layout setting is
 * comes from, first to last: a policy's lock, what the user changed while the theme is on
 * (`themeOverrides`), the theme, the user's own setting.
 *
 * The store holds the result, so whatever reads a setting reads the value in force. The
 * user's own values of the settings the layer covers are kept beside it (`ownLayout`),
 * and they alone are stored, exported and synced (`ownSettings`). Turning the theme off
 * therefore only takes the layer away: nothing was written that needs putting back.
 *
 * Tabs do the same without a theme: they are a layout of their own, on this device alone,
 * so "Search bar on top", which every device shares, waits under them.
 */

/** The settings the layer can cover. */
const COVERED_KEYS = [...LAYOUT_SETTING_KEYS, 'interfaceLayout'] as const;

/** What the user's own settings are, without the theme's layer. */
export function ownSettings(state: SettingsState): SettingsState {
  return state.themeLayerId === null && Object.keys(state.ownLayout).length === 0
    ? state
    : { ...state, ...state.ownLayout, ownLayout: {}, themeLayerId: null };
}

/**
 * Stored values of another build are put right under the theme's layer as well. `normalize`
 * comes from the store: importing it here would lead back to the store (settings-migrations.ts).
 */
export function normalizeOwnLayout(state: SettingsState, normalize: (own: SettingsState) => void): void {
  if (Object.keys(state.ownLayout).length === 0) return;
  const own = ownSettings(state);
  normalize(own);
  Object.assign(state.ownLayout, Object.fromEntries(Object.keys(state.ownLayout).map((key) => [key, own[key as keyof OwnLayout]])));
}

/** Phones have their own layout: a theme sets colours there, nothing else (PHONE_BELOW, hooks/use-media-query). */
const WIDE = '(min-width: 37.5rem)';
const isWide = () => typeof window === 'undefined' || typeof window.matchMedia !== 'function' || window.matchMedia(WIDE).matches;

/** The active theme's layout block, checked again: it may have been installed by another version. */
function activeLayout(): { id: string; layout: ThemeLayout } | null {
  const themes = currentThemes();
  const theme = themes?.activeThemeId ? themes.installedThemes.find(({ id }) => id === themes.activeThemeId) : undefined;
  const { layout } = readThemeLayout(theme?.layout);
  return theme && layout ? { id: theme.id, layout } : null;
}

/** What lies over `own`: only what differs in where it comes from, not in value. */
function layerOver(own: SettingsState): { id: string | null; values: OwnLayout } | null {
  // Simple mode (Settings > Accessibility) is a layout of its own.
  if (own.simpleMode || !isWide()) return null;
  const theme = themeLayer(own);
  const tabs = (theme?.values.proInterface ?? own.proInterface) && own.interfaceLayout !== 'default'
    && !usePolicyStore.getState().isSettingLocked('interfaceLayout');
  if (!tabs) return theme;
  return { id: theme?.id ?? null, values: { ...theme?.values, interfaceLayout: 'default' } };
}

function themeLayer(own: SettingsState): { id: string; values: ThemeLayout } | null {
  const active = activeLayout();
  if (!active) return null;
  const { isSettingLocked } = usePolicyStore.getState();
  const wanted: ThemeLayout = { ...active.layout, ...readThemeLayout(own.themeOverrides[active.id]).layout };
  const values: Record<string, unknown> = {};
  for (const key of LAYOUT_SETTING_KEYS) {
    if (!(key in wanted) || isSettingLocked(key)) continue;
    // Large targets need the room the user's own density gives them.
    if (key === 'density' && own.largeTargets === 'on') continue;
    values[key] = wanted[key];
  }
  return { id: active.id, values: values as ThemeLayout };
}

/** `own` with the theme's layer over it, as the store keeps it. */
export function layered(own: SettingsState): SettingsState {
  const layer = layerOver(own);
  if (!layer) return own.themeLayerId === null && Object.keys(own.ownLayout).length === 0 ? own : { ...own, ownLayout: {}, themeLayerId: null };
  const source = own as unknown as Record<string, unknown>;
  const ownLayout = Object.fromEntries(Object.keys(layer.values).map((key) => [key, source[key]])) as OwnLayout;
  return { ...own, ...layer.values, ownLayout, themeLayerId: layer.id };
}

/** A layout setting the user changes under a theme stays with that theme. Null when it is an ordinary change. */
export function overridePatch(state: SettingsState, key: string, value: unknown): Pick<SettingsState, 'themeOverrides'> | null {
  const id = state.themeLayerId;
  if (id === null || !LAYOUT_SETTING_KEYS.includes(key as LayoutSettingKey) || usePolicyStore.getState().isSettingLocked(key)) return null;
  return { themeOverrides: { ...state.themeOverrides, [id]: { ...state.themeOverrides[id], [key]: value } } };
}

/** The theme's own values again, for `keys` or for all of them. */
export function withoutOverrides(state: SettingsState, keys?: readonly string[]): Pick<SettingsState, 'themeOverrides'> {
  const id = state.themeLayerId;
  if (id === null || !state.themeOverrides[id]) return { themeOverrides: state.themeOverrides };
  const kept = keys ? Object.fromEntries(Object.entries(state.themeOverrides[id]).filter(([key]) => !keys.includes(key))) : {};
  const { [id]: _, ...others } = state.themeOverrides;
  return { themeOverrides: Object.keys(kept).length > 0 ? { ...others, [id]: kept } : others };
}

/** The state with the layer as it has to be now, or null when that is what it is. */
export function relayered(state: SettingsState): SettingsState | null {
  const next = layered(ownSettings(state));
  const same = next.themeLayerId === state.themeLayerId
    && COVERED_KEYS.every((key) => next[key] === state[key] && (key in next.ownLayout) === (key in state.ownLayout));
  return same ? null : next;
}

/**
 * Every write to the store goes to the user's own settings, and the layer is worked out
 * over them again. `get` gives the values in force.
 */
export function withThemeLayer(
  config: StateCreator<SettingsState, [], []>,
): StateCreator<SettingsState, [], []> {
  return (rawSet, get, api) => {
    const set = ((partial, replace) => {
      rawSet((state) => {
        const own = ownSettings(state);
        const patch = typeof partial === 'function' ? partial(own) : partial;
        return layered(replace ? (patch as SettingsState) : { ...own, ...patch });
      }, true);
    }) as typeof rawSet;
    api.setState = set;
    return config(set, get, api);
  };
}

/**
 * Works the layer out again whenever the theme, the policy or the window's width changes
 * it. `uninstalled`: what was changed under a theme goes with it. `overridden`: the themes
 * something was changed under.
 */
export function followThemeLayer(relayer: () => void, uninstalled: (id: string) => void, overridden: () => string[]): void {
  whenThemesLoad((themes) => {
    // Another window can have written back what was changed under a theme that is gone.
    const { installedThemes } = themes.getState();
    for (const id of overridden()) if (!installedThemes.some((theme) => theme.id === id)) uninstalled(id);
    relayer();
    themes.subscribe((state, prev) => {
      if (state.activeThemeId === prev.activeThemeId && state.installedThemes === prev.installedThemes) return;
      for (const { id } of prev.installedThemes) if (!state.installedThemes.some((theme) => theme.id === id)) uninstalled(id);
      relayer();
    });
  });
  usePolicyStore.subscribe((state, prev) => {
    if (state.policy !== prev.policy) relayer();
  });
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') window.matchMedia(WIDE).addEventListener?.('change', relayer);
}

/** The layer as the boot script lays it over the stored settings, so a reload starts in the theme's layout. */
export function cacheLayer(state: SettingsState): void {
  try {
    const covered = Object.keys(state.ownLayout) as (keyof OwnLayout)[];
    const values = covered.length === 0 ? null : JSON.stringify(Object.fromEntries(covered.map((key) => [key, state[key]])));
    if (values === null) window.localStorage.removeItem(LAYOUT_CACHE_KEY);
    else if (window.localStorage.getItem(LAYOUT_CACHE_KEY) !== values) window.localStorage.setItem(LAYOUT_CACHE_KEY, values);
  } catch {
    /* storage unavailable */
  }
}
