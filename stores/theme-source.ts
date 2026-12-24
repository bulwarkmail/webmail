import type { InstalledTheme } from '@/lib/plugin-types';

/**
 * The themes, for the settings' layer. The theme store reads settings, so the settings
 * can't import it: whichever of the two loaded first would find the other half made. The
 * theme store names itself here instead, and what needs it waits until it has.
 */
interface ThemesState {
  activeThemeId: string | null;
  installedThemes: InstalledTheme[];
}

interface ThemeSource {
  getState: () => ThemesState;
  subscribe: (listener: (state: ThemesState, prev: ThemesState) => void) => () => void;
}

let source: ThemeSource | null = null;
const waiting: ((themes: ThemeSource) => void)[] = [];

export function provideThemes(themes: ThemeSource): void {
  source = themes;
  for (const run of waiting.splice(0)) run(themes);
}

export const currentThemes = (): ThemesState | null => source?.getState() ?? null;

export function whenThemesLoad(run: (themes: ThemeSource) => void): void {
  if (source) run(source);
  else waiting.push(run);
}
