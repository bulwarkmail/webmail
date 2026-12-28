'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import {
  CUSTOMIZABLE_TOKENS,
  compileCustomTokensCSS,
  countCustomTokens,
  cssColorToHex,
  themeTokenKey,
  type CustomThemeTokens,
  type CustomizableTokenSpec,
  type CustomTokenVariant,
} from '@/lib/theme-custom-tokens';
import { parseHexInput } from '@/lib/picker-color';
import { useThemeStore } from '@/stores/theme-store';
import { ChevronDown, ChevronUp, RotateCcw } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { captureAnchorRect } from '@/components/ui/anchored-popover';
import { ColorPicker } from '@/components/ui/color-picker';
import { RadioGroup } from './settings-section';
import { useThemeLook } from './theme-preview';

const GROUPS: readonly CustomizableTokenSpec['group'][] = ['accent', 'surfaces', 'text', 'status'];

interface TokenRowProps {
  spec: CustomizableTokenSpec;
  label: string;
  value: string;
  variant: CustomTokenVariant;
  overrides: CustomThemeTokens | undefined;
  resetLabel: string;
  onChange: (hex: string) => void;
  onReset: () => void;
}

function TokenRow({ spec, label, value, variant, overrides, resetLabel, onChange, onReset }: TokenRowProps) {
  const keywords = useTranslations('settings.keywords');
  const override = overrides?.[variant]?.[spec.token];
  const anchor = useRef<HTMLButtonElement>(null);
  const [rect, setRect] = useState<ReturnType<typeof captureAnchorRect>>(null);
  const [draft, setDraft] = useState(override ?? value);

  useEffect(() => {
    setDraft(override ?? value);
  }, [override, value]);

  const commit = (raw: string) => {
    const hex = parseHexInput(raw);
    if (hex) {
      if (hex !== (override ?? value)) onChange(hex);
      setDraft(hex);
    } else {
      setDraft(override ?? value);
    }
  };

  return (
    <div className="flex items-center justify-between gap-2 py-1" data-custom-token={spec.token}>
      <button
        ref={anchor}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={!!rect}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-sm py-1 text-start text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        onClick={() => setRect(captureAnchorRect(anchor.current))}
      >
        <span
          className="size-5 shrink-0 rounded-sm outline outline-1 -outline-offset-1 outline-foreground/25"
          style={{ backgroundColor: override ?? value }}
        />
        <span className="break-words">{label}</span>
      </button>
      {rect && (
        <ColorPicker
          label={label}
          value={override ?? value}
          anchorRect={rect}
          anchorRef={anchor}
          onClose={() => setRect(null)}
          onSave={onChange}
          preview={(hex) => createPortal(
            <style>{compileCustomTokensCSS({ [variant]: { ...overrides?.[variant], [spec.token]: hex } })}</style>,
            document.head,
          )}
        />
      )}
      <div className="flex items-center gap-1 shrink-0">
        <input
          type="text"
          data-field=""
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={(e) => commit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit(draft);
            if (e.key === 'Escape') setDraft(override ?? value);
          }}
          dir="ltr"
          aria-invalid={!parseHexInput(draft) || undefined}
          title={!parseHexInput(draft) ? keywords('invalid_color') : undefined}
          aria-label={`${label} hex`}
          maxLength={7}
          spellCheck={false}
          className="h-8 w-[5.25rem] rounded-md bg-muted px-2 text-center font-mono text-xs text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-invalid:outline-2 aria-invalid:outline-destructive"
        />
        {override ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onReset}
            title={resetLabel}
            aria-label={`${resetLabel} (${label})`}
            className="h-7 w-7 text-muted-foreground hover:text-foreground"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </Button>
        ) : (
          <span className="w-7" aria-hidden="true" />
        )}
      </div>
    </div>
  );
}

export function ThemeCustomTokens({ isDark }: { isDark: boolean }) {
  const t = useTranslations('settings.themes.custom_tokens');
  const tVariant = useTranslations('settings.appearance.theme');
  const activeThemeId = useThemeStore((s) => s.activeThemeId);
  const installedThemes = useThemeStore((s) => s.installedThemes);
  const customTokens = useThemeStore((s) => s.customTokens);
  const setCustomToken = useThemeStore((s) => s.setCustomToken);
  const clearCustomToken = useThemeStore((s) => s.clearCustomToken);
  const resetCustomTokens = useThemeStore((s) => s.resetCustomTokens);

  const [open, setOpen] = useState(false);
  const [variant, setVariant] = useState<CustomTokenVariant>(isDark ? 'dark' : 'light');

  // Keep the editor mode aligned when the user switches app light/dark mode.
  useEffect(() => {
    setVariant(isDark ? 'dark' : 'light');
  }, [isDark]);

  const activeTheme = useMemo(
    () => (activeThemeId ? installedThemes.find((item) => item.id === activeThemeId) : undefined),
    [activeThemeId, installedThemes],
  );
  const key = themeTokenKey(activeThemeId);
  const overrides = customTokens[key];
  const totalCount = countCustomTokens(overrides);

  const canLight = !activeTheme || activeTheme.variants.includes('light');
  const canDark = !activeTheme || activeTheme.variants.includes('dark');
  const effectiveVariant: CustomTokenVariant =
    variant === 'dark' && !canDark ? 'light' : variant === 'light' && !canLight ? 'dark' : variant;

  const variantCount = countCustomTokens(overrides, effectiveVariant);
  const live = (effectiveVariant === 'dark') === isDark;
  const sample = useRef<HTMLSpanElement>(null);
  const look = useThemeLook(open && !live ? activeTheme : undefined, effectiveVariant === 'dark', 'regular');
  const [liveColors, setLiveColors] = useState<Record<string, string>>({});
  // Resolve the other mode on an invisible sample, without switching the window.
  useLayoutEffect(() => {
    if (!open || !sample.current) return;
    const style = getComputedStyle(live ? document.documentElement : sample.current);
    const next: Record<string, string> = {};
    for (const { token } of CUSTOMIZABLE_TOKENS) {
      next[token] = cssColorToHex(style.getPropertyValue(`--color-${token}`).trim()) ?? '#808080';
    }
    setLiveColors(next);
  }, [open, live, look, activeThemeId, activeTheme?.css, overrides]);

  return (
    <div className="mt-4 border-t border-border pt-3" data-testid="theme-custom-tokens">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 px-2 text-xs text-foreground"
          aria-expanded={open}
          data-testid="toggle-custom-tokens"
          onClick={() => setOpen((v) => !v)}
        >
          {open ? <ChevronUp className="me-1 h-3.5 w-3.5" /> : <ChevronDown className="me-1 h-3.5 w-3.5" />}
          {t('title')}
          {totalCount > 0 && (
            <span className="ms-1.5 text-muted-foreground">({totalCount})</span>
          )}
        </Button>
        {totalCount > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
            data-testid="reset-all-custom-tokens"
            onClick={() => resetCustomTokens(activeThemeId)}
          >
            <RotateCcw className="me-1 h-3 w-3" />
            {t('reset_all')}
          </Button>
        )}
      </div>

      {open && (
        <div className="@container mt-2 space-y-4">
          <span ref={sample} hidden style={live ? undefined : look?.tokens} />
          {canLight && canDark && (
            <RadioGroup
              value={effectiveVariant}
              options={(['light', 'dark'] as const).map((mode) => ({ value: mode, label: tVariant(mode) }))}
              onChange={(mode) => setVariant(mode as CustomTokenVariant)}
            />
          )}
          <div className="space-y-4">
            {GROUPS.map((group) => {
              const items = CUSTOMIZABLE_TOKENS.filter((s) => s.group === group);
              return (
                <div key={group}>
                  <div className="mb-1 text-xs font-medium text-muted-foreground">
                    {t(`groups.${group}`)}
                  </div>
                  <div className="grid grid-cols-1 gap-x-6 @xl:grid-cols-2">
                    {items.map((spec) => (
                      <TokenRow
                        key={`${key}-${effectiveVariant}-${spec.token}`}
                        spec={spec}
                        label={t(`tokens.${spec.labelKey}`)}
                        value={liveColors[spec.token] ?? '#808080'}
                        variant={effectiveVariant}
                        overrides={overrides}
                        resetLabel={t('reset_one')}
                        onChange={(hex) => setCustomToken(activeThemeId, effectiveVariant, spec.token, hex)}
                        onReset={() => clearCustomToken(activeThemeId, effectiveVariant, spec.token)}
                      />
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          {variantCount > 0 && totalCount > variantCount && (
            <div className="flex justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={() => resetCustomTokens(activeThemeId, effectiveVariant)}
              >
                <RotateCcw className="me-1 h-3 w-3" />
                {t('reset_variant', { mode: tVariant(effectiveVariant) })}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
