'use client';

import { useEffect, useId, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { InstalledTheme } from '@/lib/plugin-types';
import { movedThemeName } from '@/lib/moved-themes';
import { themeParts } from '@/lib/theme-layout';
import { useThemeStore } from '@/stores/theme-store';
import { ThemePreview } from './theme-preview';
import { ThemeCustomTokens } from './theme-custom-tokens';
import { useChooseTheme } from './use-choose-theme';
import { Check, Lock, ChevronDown, ChevronUp, ExternalLink } from '@/components/icons';
import { Button, TOUCH_HIT_AREA } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { useStalwartAdmin } from '@/hooks/use-stalwart-admin';
import { adminPath } from '@/lib/admin/admin-nav';
import { openAdminConsole } from '@/lib/admin/open-console';

/** Cards shown before "Show all": one row of the grid. */
const COLLAPSED_THEME_COUNT = 3;
const THEME_DIRECTORY_URL = 'https://extensions.bulwarkmail.org/themes';
import { usePolicyStore } from '@/stores/policy-store';

/**
 * The theme gallery: the grid (with its lock notice) inside the Appearance
 * page's Theme section, right under the light/dark choice.
 */
export function ThemesSettings() {
  const t = useTranslations('settings.themes');
  const { installedThemes, activeThemeId, awaitedThemeId, activateTheme } = useThemeStore();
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

  const choose = useChooseTheme();
  // What a theme changes besides its look stands below the cards, so they are all as tall.
  const textId = useId();
  const arranging = shownCards.filter((theme) => theme && themeParts(theme.layout).length > 0) as InstalledTheme[];

  const movedName = forcedThemeId || installedThemes.some((theme) => theme.id === awaitedThemeId) ? null : movedThemeName(awaitedThemeId);

  const grid = (
    <>
      {movedName && awaitedThemeId && <MovedTheme id={awaitedThemeId} name={movedName} />}
      {forcedThemeId && (
        <p className="mb-3 flex items-center gap-1 text-xs text-muted-foreground">
          <Lock className="w-3 h-3 shrink-0" aria-hidden="true" />
          {t('locked')}
        </p>
      )}

      {/* Theme Grid */}
      <div className="grid grid-cols-2 @lg:grid-cols-3 gap-4">
        {shownCards.map((theme) => {
          const isForceEnabled = !!theme && (theme.id === forcedThemeId || !!theme.forceEnabled || isThemeForceEnabled(theme.id));
          return (
            <ThemeCard
              key={theme?.id ?? 'default'}
              theme={theme ?? undefined}
              isDark={isDark}
              isActive={activeThemeId === (theme?.id ?? null)}
              isDefault={!!theme && themePolicy.defaultThemeId === theme.id}
              isForceEnabled={isForceEnabled}
              disabled={Boolean(forcedThemeId) && !isForceEnabled}
              describedBy={theme && arranging.includes(theme) ? `${textId}-${theme.id}` : undefined}
              onActivate={() => choose(theme?.id ?? null)}
            />
          );
        })}
        {!collapsed && !forcedThemeId && <MoreThemes />}
      </div>
      {arranging.map((theme) => <ThemeChanges key={theme.id} id={`${textId}-${theme.id}`} theme={theme} />)}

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

      <ThemeCustomTokens isDark={isDark} />
    </>
  );

  return (
    <div data-search-label={t('title')} className="py-3">
      <div className="text-sm font-medium text-foreground">{t('title')}</div>
      <p className="text-xs text-muted-foreground mt-1 mb-3">{t('description')}</p>
      {grid}
    </div>
  );
}

/** Why the theme somebody had picked is gone, and how it comes back. */
function MovedTheme({ id, name }: { id: string; name: string }) {
  const t = useTranslations('settings.themes');
  const isAdmin = useStalwartAdmin();
  return (
    <p data-testid="themes-moved" className="mb-3 text-sm text-foreground">
      {isAdmin ? t('moved_admin', { name }) : t('moved', { name })}{' '}
      {isAdmin && (
        <button type="button" className="text-primary hover:underline" onClick={() => openAdminConsole(adminPath('marketplace', id))}>
          {t('more_open')}
        </button>
      )}
    </p>
  );
}

/** The last card: where more themes come from. Everybody can look at them in the directory; an administrator installs them. */
function MoreThemes() {
  const t = useTranslations('settings.themes');
  const isAdmin = useStalwartAdmin();
  return (
    <div data-testid="themes-more">
      <div className="mb-2 grid aspect-[16/10] w-full place-items-center rounded-md border border-dashed border-border p-2">
        <a
          href={THEME_DIRECTORY_URL}
          target="_blank"
          rel="noopener noreferrer"
          data-button="outline"
          data-button-size="sm"
          className={cn('inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md border border-input bg-background px-3 py-1 text-center text-xs font-medium transition-colors hover:bg-accent hover:text-accent-foreground', TOUCH_HIT_AREA)}
        >
          {t('more_browse')}
          <ExternalLink className="hidden size-3.5 shrink-0 @lg:block" aria-hidden="true" />
        </a>
      </div>
      <div className="text-sm font-medium text-foreground">{t('more')}</div>
      {isAdmin ? (
        <button type="button" className="block text-start text-xs text-primary hover:underline" onClick={() => openAdminConsole(`${adminPath('marketplace')}?type=theme`)}>
          {t('more_open')}
        </button>
      ) : (
        <p className="text-xs text-muted-foreground">{t('more_ask')}</p>
      )}
    </div>
  );
}

/** What a theme arranges besides its colours, told before it is chosen. */
function ThemeChanges({ id, theme }: { id: string; theme: InstalledTheme }) {
  const t = useTranslations('settings.themes');
  const changed = themeParts(theme.layout);
  const parts = new Intl.ListFormat(useLocale(), { type: 'conjunction' }).format(changed.map((part) => t(`part.${part}`)));
  return (
    <p id={id} data-theme-changes="" className="mt-3 text-xs text-muted-foreground">
      <bdi className="me-1 font-medium text-foreground">{theme.name}</bdi> {changed.length > 3 ? t('changes_much') : t('changes', { parts })}
    </p>
  );
}

// ─── Theme Card ──────────────────────────────────────────────

interface ThemeCardProps {
  /** Without one it is the built-in theme. */
  theme?: InstalledTheme;
  isDark: boolean;
  isActive: boolean;
  isDefault: boolean;
  isForceEnabled: boolean;
  disabled: boolean;
  describedBy?: string;
  onActivate: () => void;
}

function ThemeCard({ theme, isDark, isActive, isDefault, isForceEnabled, disabled, describedBy, onActivate }: ThemeCardProps) {
  const t = useTranslations('settings.themes');
  const tVariant = useTranslations('settings.appearance.theme');
  const name = theme?.name ?? t('default_name');
  // Most themes have both modes: only the one that has a single mode says so.
  const only = theme?.variants.length === 1 ? theme.variants[0] : undefined;
  return (
    <div data-search-label={name} className="relative">
      <button
        type="button"
        onClick={onActivate}
        disabled={disabled}
        aria-pressed={isActive}
        aria-describedby={describedBy}
        className="group block w-full text-start disabled:cursor-not-allowed disabled:opacity-60"
      >
        {/* The marketplace's picture when the theme brings one, else its window drawn small. */}
        <span className="mb-2 block aspect-[16/10] w-full overflow-hidden rounded-md border border-border transition-colors group-enabled:group-hover:border-muted-foreground">
          {theme?.preview
            ? <img src={theme.preview} alt="" className="w-full h-full object-cover" />
            : <ThemePreview theme={theme} isDark={isDark} />}
        </span>
        <span className="flex h-5 items-center gap-2">
          <span className="min-w-0 truncate text-sm font-medium text-foreground">{name}</span>
          {(only || isDefault) && <span className="shrink-0 text-xs text-muted-foreground">{only ? tVariant(only) : t('default_badge')}</span>}
          {isForceEnabled && <span title={t('admin_enforced')} className="shrink-0 text-muted-foreground"><Lock className="size-3.5" /></span>}
          {isActive && (
            <span className="ms-auto grid size-4 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground">
              <Check className="size-3" />
            </span>
          )}
        </span>
        <span className="block h-4 truncate text-xs text-muted-foreground">{theme?.author ?? 'Bulwark'}</span>
      </button>
    </div>
  );
}
