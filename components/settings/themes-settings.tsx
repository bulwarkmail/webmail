'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { themeParts, type ThemeLayout } from '@/lib/theme-layout';
import { useThemeStore } from '@/stores/theme-store';
import { SettingsSection } from './settings-section';
import { resolveThemeColors, ThemePreview } from './theme-preview';
import { cn } from '@/lib/cn';
import { Check, Lock, ChevronDown, ChevronUp } from '@/components/icons';
import { Button } from '@/components/ui/button';

/** Cards shown before "Show all": one row of the grid. */
const COLLAPSED_THEME_COUNT = 3;
import { toast } from '@/stores/toast-store';
import { usePolicyStore } from '@/stores/policy-store';

/**
 * The theme gallery. On its own it is a section; `embedded` draws only the
 * grid (with its lock notice) inside the Appearance page's Theme section,
 * right under the light/dark choice.
 */
export function ThemesSettings({ embedded }: { embedded?: boolean } = {}) {
  const t = useTranslations('settings.themes');
  const { installedThemes, activeThemeId, activateTheme } = useThemeStore();
  const { isThemeDisabled, getThemePolicy, getForcedThemeId, isThemeForceEnabled } = usePolicyStore();
  const themePolicy = getThemePolicy();
  const forcedThemeId = getForcedThemeId(installedThemes.map((theme) => theme.id));

  // Fetch again on open, so a theme the admin just installed in this tab
  // shows up without a reload.
  useEffect(() => {
    void useThemeStore.getState().syncServerThemes();
  }, []);

  // Render each preview in the variant matching the app's current mode, and
  // keep it in sync when the user toggles light/dark elsewhere.
  const [isDark, setIsDark] = useState(false);
  useEffect(() => {
    const root = document.documentElement;
    const update = () => setIsDark(root.classList.contains('dark'));
    update();
    const obs = new MutationObserver(update);
    obs.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, []);

  // Filter out themes disabled by admin policy
  const visibleThemes = installedThemes.filter(
    theme => !isThemeDisabled(theme.id, !!theme.builtIn)
  );

  // One row of cards until "Show all": the gallery is long and most people
  // never change the theme. The active theme always stays in that row.
  const [expanded, setExpanded] = useState(false);
  const cards: (typeof visibleThemes[number] | null)[] = [null, ...visibleThemes];
  const activeIndex = Math.max(0, cards.findIndex((theme) => (theme?.id ?? null) === activeThemeId));
  const collapsed = !expanded && cards.length > COLLAPSED_THEME_COUNT;
  const shownCards = collapsed
    ? (activeIndex < COLLAPSED_THEME_COUNT
        ? cards.slice(0, COLLAPSED_THEME_COUNT)
        : [...cards.slice(0, COLLAPSED_THEME_COUNT - 1), cards[activeIndex]])
    : cards;
  // A search result for a hidden theme asks the gallery to open first.
  useEffect(() => {
    const handler = (e: Event) => {
      const label = (e as CustomEvent<{ label?: string }>).detail?.label;
      if (label && visibleThemes.some((theme) => theme.name === label)) setExpanded(true);
    };
    window.addEventListener('settings-reveal', handler);
    return () => window.removeEventListener('settings-reveal', handler);
  }, [visibleThemes]);

  useEffect(() => {
    if (forcedThemeId && activeThemeId !== forcedThemeId) {
      activateTheme(forcedThemeId, { chosen: false });
    }
  }, [activeThemeId, activateTheme, forcedThemeId]);

  // If the active theme was disabled by admin, fall back to default
  useEffect(() => {
    if (activeThemeId) {
      const activeTheme = installedThemes.find(t => t.id === activeThemeId);
      if (activeTheme && isThemeDisabled(activeThemeId, !!activeTheme.builtIn)) {
        activateTheme(forcedThemeId ?? null, { chosen: false });
      }
    }
  }, [activeThemeId, activateTheme, forcedThemeId, installedThemes, isThemeDisabled]);

  const handleActivate = (id: string | null) => {
    // Clicking the already-active theme is a no-op (no re-apply, no toast).
    if (id === activeThemeId) return;

    if (forcedThemeId && id !== forcedThemeId) {
      const forcedTheme = installedThemes.find((theme) => theme.id === forcedThemeId);
      toast.info(t('forced', { name: forcedTheme?.name ?? t('admin_theme') }));
      return;
    }

    activateTheme(id);
    toast.success(id ? t('activated') : t('default_restored'));
  };

  const grid = (
    <>
      {forcedThemeId && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/40 dark:bg-amber-950/20 dark:text-amber-300">
          {t('locked')}
        </div>
      )}

      {/* Theme Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        {shownCards.map((theme) => {
          if (!theme) {
            return (
              <ThemeCard
                key="default"
                name={t('default_name')}
                author="Bulwark"
                isDefaultTheme
                variants={['light', 'dark']}
                isDark={isDark}
                isActive={activeThemeId === null}
                isBuiltIn
                isDefault={!themePolicy.defaultThemeId}
                disabled={Boolean(forcedThemeId)}
                onActivate={() => handleActivate(null)}
              />
            );
          }
          const isForceEnabled = theme.id === forcedThemeId || theme.forceEnabled || isThemeForceEnabled(theme.id);
          return (
            <ThemeCard
              key={theme.id}
              name={theme.name}
              author={theme.author}
              preview={theme.preview}
              css={theme.css}
              isDark={isDark}
              isActive={activeThemeId === theme.id}
              isBuiltIn={theme.builtIn}
              isDefault={themePolicy.defaultThemeId === theme.id}
              isForceEnabled={isForceEnabled}
              disabled={Boolean(forcedThemeId) && !isForceEnabled}
              variants={theme.variants}
              layout={theme.layout}
              onActivate={() => handleActivate(theme.id)}
            />
          );
        })}
      </div>

      {cards.length > COLLAPSED_THEME_COUNT && (
        <Button
          variant="ghost"
          size="sm"
          className="mt-3 text-xs"
          aria-expanded={!collapsed}
          data-testid="themes-show-all"
          onClick={() => setExpanded((v) => !v)}
        >
          {collapsed ? <ChevronDown className="w-3.5 h-3.5 me-1" /> : <ChevronUp className="w-3.5 h-3.5 me-1" />}
          {collapsed ? t('show_all', { count: cards.length }) : t('show_fewer')}
        </Button>
      )}
    </>
  );

  if (embedded) {
    return (
      <div data-search-label={t('title')} className="py-3">
        <div className="text-sm font-medium text-foreground">{t('title')}</div>
        <p className="text-xs text-muted-foreground mt-1 mb-3">{t('description')}</p>
        {grid}
      </div>
    );
  }

  return (
    <SettingsSection title={t('title')} description={t('description')}>
      {grid}
    </SettingsSection>
  );
}

// ─── Theme Card ──────────────────────────────────────────────

interface ThemeCardProps {
  name: string;
  author: string;
  preview?: string;
  css?: string;
  isDark?: boolean;
  isDefaultTheme?: boolean;
  isActive: boolean;
  isBuiltIn: boolean;
  isDefault?: boolean;
  isForceEnabled?: boolean;
  disabled?: boolean;
  variants?: ('light' | 'dark')[];
  /** What it changes besides colours, told before it is chosen. */
  layout?: ThemeLayout;
  onActivate: () => void;
}

function ThemeCard({ name, author, preview, css, isDark, isDefaultTheme, isActive, isDefault, isForceEnabled, disabled, variants, layout, onActivate }: ThemeCardProps) {
  const t = useTranslations('settings.themes');
  const changed = themeParts(layout);
  const parts = new Intl.ListFormat(useLocale(), { type: 'conjunction' }).format(changed.map((part) => t(`part.${part}`)));
  const tVariant = useTranslations('settings.appearance.theme');
  const colors = resolveThemeColors({ css, variants, isDark: !!isDark, isDefaultTheme: !!isDefaultTheme });
  return (
    <div data-search-label={name} className="relative">
      <button
        type="button"
        onClick={onActivate}
        disabled={disabled}
        className={cn(
          'flex flex-col items-center p-3 rounded-xl border-2 transition-all text-start w-full disabled:cursor-not-allowed disabled:opacity-60',
          isActive
            ? 'border-primary bg-primary/5 ring-1 ring-primary/20'
            : 'border-border hover:border-primary/40 bg-card',
          disabled && !isActive && 'hover:border-border'
        )}
      >
        {/* Preview: marketplace image when shipped, otherwise a mini app
            mockup painted from the theme's own colour tokens. */}
        <div className="w-full aspect-[16/10] rounded-lg mb-2 overflow-hidden bg-muted">
          {preview ? (
            <img src={preview} alt={name} className="w-full h-full object-cover" />
          ) : (
            <ThemePreview colors={colors} />
          )}
        </div>

        {/* Info */}
        <div className="w-full">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span className="min-w-0 max-w-full text-sm font-medium text-foreground truncate">{name}</span>
            <div className="flex items-center gap-1 flex-shrink-0">
              {isForceEnabled && (
                <span className="text-[0.625rem] px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400 font-medium flex items-center gap-0.5" title={t('admin_enforced')}>
                  <Lock className="w-3 h-3" />
                </span>
              )}
              {/* The built-in theme is called Default already: a badge saying so again is noise. */}
              {isDefault && !isDefaultTheme && (
                <span className="text-[0.625rem] px-1.5 py-0.5 rounded bg-primary/10 text-primary font-medium">{t('default_badge')}</span>
              )}
              {isActive && <Check className="w-4 h-4 text-primary" />}
            </div>
          </div>
          <span className="text-xs text-muted-foreground truncate block">{author}</span>
          {parts && <span data-theme-changes="" className="mt-1 block text-xs text-foreground">{changed.length > 3 ? t('changes_much') : t('changes', { parts })}</span>}
          {variants && (
            <div className="flex gap-1 mt-1">
              {variants.map(v => (
                <span key={v} className="text-[0.625rem] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                  {tVariant(v)}
                </span>
              ))}
            </div>
          )}
        </div>
      </button>
    </div>
  );
}
