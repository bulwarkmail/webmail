"use client";

import { useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { InstalledTheme } from '@/lib/plugin-types';
import { pluginStorage } from '@/lib/plugin-storage';
import { readThemeLook, type ThemeLook } from '@/lib/theme-look';
import { mergeThemeWithCustomTokens, themeTokenKey } from '@/lib/theme-custom-tokens';
import { DEFAULT_SETTINGS } from '@/stores/settings-state';
import { useSettingsStore } from '@/stores/settings-store';
import { useThemeStore } from '@/stores/theme-store';
import { WindowSketch, type Arrangement, type SketchShell } from './window-sketch';

type SketchTheme = Pick<InstalledTheme, 'id' | 'css' | 'skin' | 'variants' | 'builtIn' | 'layout'>;

/** A theme's stylesheets. The page keeps those of the theme in use; the others are in the browser's storage. Null until they are read. */
function useThemeFiles(theme: SketchTheme | undefined): { css?: string; skin?: string } | null {
  const [read, setRead] = useState<{ id: string; css?: string; skin?: string } | null>(null);
  const id = theme?.id;
  const missing = !!theme && !theme.builtIn && (!theme.css || !theme.skin);
  useEffect(() => {
    if (!id || !missing) return;
    let gone = false;
    void Promise.all([pluginStorage.getThemeCSS(id), pluginStorage.getThemeSkin(id)])
      .catch(() => [null, null])
      .then(([css, skin]) => { if (!gone) setRead({ id, css: css ?? undefined, skin: skin ?? undefined }); });
    return () => { gone = true; };
  }, [id, missing, theme?.css]);
  return useMemo(() => {
    if (!missing) return { css: theme?.css, skin: theme?.skin };
    return read?.id === id ? { css: theme?.css || read?.css, skin: theme?.skin ?? read?.skin } : null;
  }, [missing, theme?.css, theme?.skin, read, id]);
}

export function useThemeLook(theme: SketchTheme | undefined, isDark: boolean, density: string): ThemeLook | null {
  const files = useThemeFiles(theme);
  const overrides = useThemeStore((s) => s.customTokens[themeTokenKey(theme?.id)]);
  return useMemo(() => {
    if (!files) return null;
    const css = mergeThemeWithCustomTokens(files.css ?? '', overrides);
    return readThemeLook({ id: theme?.id, css: css || undefined, skin: files.skin, variants: theme?.variants, isDark, density });
  }, [files, overrides, theme?.id, theme?.variants, isDark, density]);
}

/** A theme's window: its colours, corners and lines, and the arrangement its `layout` block asks for. No theme is the built-in one. */
export function ThemePreview({ theme, isDark }: { theme?: SketchTheme; isDark: boolean }) {
  const arrangement: Arrangement = { ...DEFAULT_SETTINGS, ...theme?.layout, shell: theme?.layout?.proInterface ? 'tabs' : 'default' };
  const look = useThemeLook(theme, isDark, arrangement.density);
  return look && <WindowSketch look={look} arrangement={arrangement} />;
}

/** The window as this user has it, in the theme in use, with another interface or mail layout. */
export function LayoutSketch({ shell, mail }: { shell: SketchShell; mail: Arrangement['mailLayout'] }) {
  const theme = useThemeStore((s) => s.installedThemes.find(({ id }) => id === s.activeThemeId));
  const isDark = useThemeStore((s) => s.resolvedTheme === 'dark');
  const settings = useSettingsStore(useShallow((s) => ({
    density: s.density, topBar: s.topBar, statusBar: s.statusBar, hideSingleTab: s.hideSingleTab, folderHeader: s.folderHeader,
    listHeader: s.listHeader, listColumns: s.listColumns, cardLines: s.cardLines, toolbarPosition: s.toolbarPosition,
  })));
  const look = useThemeLook(theme, isDark, settings.density);
  return look && <WindowSketch look={look} arrangement={{ ...settings, shell, mailLayout: mail }} tabs={3} />;
}
