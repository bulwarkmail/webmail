"use client";

import { useRef } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { endTabsThemeQuestion, useTabsThemeQuestion } from '@/lib/tabs-theme-question';
import { usePolicyStore } from '@/stores/policy-store';
import { useThemeStore } from '@/stores/theme-store';
import { useChooseTheme } from './use-choose-theme';

/** Under Tabs, once: whether the installed theme that is made for them should be used. */
export function TabsThemeQuestion() {
  const t = useTranslations('settings.appearance.interface_layout');
  const { installedThemes, activeThemeId } = useThemeStore();
  const { isThemeDisabled, getForcedThemeId, isFeatureEnabled } = usePolicyStore();
  const over = useTabsThemeQuestion((s) => s.over);
  const choose = useChooseTheme();
  const row = useRef<HTMLDivElement>(null);

  const madeForTabs = installedThemes.filter((theme) => theme.layout?.proInterface && !isThemeDisabled(theme.id, theme.builtIn));
  const theme = madeForTabs[0];
  const forced = getForcedThemeId(installedThemes.map(({ id }) => id)) !== null || installedThemes.some((entry) => entry.forceEnabled);
  if (over || !theme || forced || !isFeatureEnabled('themesEnabled') || madeForTabs.some(({ id }) => id === activeThemeId)) return null;

  const answer = (use: boolean) => {
    // The row goes, so the keys go on from the layout that is chosen.
    row.current?.parentElement?.querySelector<HTMLElement>('[data-option-value][aria-pressed="true"]')?.focus();
    if (use) choose(theme.id);
    endTabsThemeQuestion();
  };
  return (
    <div ref={row} role="status" data-testid="tabs-theme-question" className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <p className="min-w-48 flex-1 text-xs text-foreground">{t('tabs_theme', { name: theme.name })}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="xs" className="text-xs" onClick={() => answer(true)}>{t('tabs_theme_use', { name: theme.name })}</Button>
        <Button size="xs" className="text-xs" variant="ghost" onClick={() => answer(false)}>{t('tabs_theme_no')}</Button>
      </div>
    </div>
  );
}
