import { useTranslations } from 'next-intl';
import { endTabsThemeQuestion } from '@/lib/tabs-theme-question';
import { usePolicyStore } from '@/stores/policy-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useThemeStore } from '@/stores/theme-store';
import { toast } from '@/stores/toast-store';

/** Picks a theme, null being the built-in one: a card of the gallery, and the question under Tabs. */
export function useChooseTheme(): (id: string | null) => void {
  const t = useTranslations('settings.themes');
  return (id) => {
    const { installedThemes, activeThemeId, awaitedThemeId, activateTheme } = useThemeStore.getState();
    // The theme in use already: nothing to apply, nothing to say, unless another one is waited for.
    if (id === activeThemeId && !awaitedThemeId) return;
    const forcedThemeId = usePolicyStore.getState().getForcedThemeId(installedThemes.map((theme) => theme.id));
    if (forcedThemeId && id !== forcedThemeId) {
      const forcedTheme = installedThemes.find((theme) => theme.id === forcedThemeId);
      toast.info(t('forced', { name: forcedTheme?.name ?? t('admin_theme') }));
      return;
    }
    // Whoever picks a theme with tabs on, or one that is made for them, has answered.
    if (useSettingsStore.getState().proInterface || installedThemes.find((theme) => theme.id === id)?.layout?.proInterface) endTabsThemeQuestion();
    activateTheme(id);
    toast.success(id ? t('activated') : t('default_restored'));
  };
}
