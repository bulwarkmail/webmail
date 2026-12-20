'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus, X } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { inputClass } from '@/components/admin/config-items';
import { withBasePath } from '@/lib/browser-navigation';
import { cn } from '@/lib/cn';
import { checkThemeFontFace, EMPTY_THEME_FONT_ROW, type ThemeFontFace, type ThemeFontRow } from '@/lib/theme-fonts';

const SAMPLE = 'Aa Bb Cc Ää Öö Üü ß 0123456789';

/** Waits this long after the last keystroke in a path before trying the file. */
const LOAD_DELAY_MS = 400;

interface ThemeFontsEditorProps {
  rows: ThemeFontRow[];
  onChange: (rows: ThemeFontRow[]) => void;
}

/**
 * The fonts list on Branding: one row per file, with a sample drawn in the
 * file itself, so a wrong path shows up here and not as a theme that falls
 * back to the default font.
 */
export function ThemeFontsEditor({ rows, onChange }: ThemeFontsEditorProps) {
  const t = useTranslations('admin.fonts');
  const tAdminCommon = useTranslations('admin.common');
  const update = (index: number, patch: Partial<ThemeFontRow>) =>
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  return (
    <div className="space-y-3">
      {rows.length === 0 && (
        <p className="text-sm text-muted-foreground">{t('empty')}</p>
      )}
      {rows.map((row, index) => {
        const label = row.family.trim() || t('fallback_name', { number: index + 1 });
        const blank = !Object.values(row).some((v) => v.trim());
        const checked = blank ? null : checkThemeFontFace(row);
        return (
          <div key={index} className="space-y-3 rounded-lg border border-border p-3" data-testid="theme-font-row">
            {/* Family and file on the first line, the optional fields below it. */}
            <div className="flex items-start gap-2">
              <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-6">
                <input
                  type="text"
                  value={row.family}
                  onChange={(e) => update(index, { family: e.target.value })}
                  placeholder={t('family_placeholder', { example: 'Source Sans 3' })}
                  aria-label={t('family_label', { font: label })}
                  autoComplete="off"
                  spellCheck={false}
                  className={cn(inputClass, 'w-full min-w-0 sm:col-span-2')}
                />
                <input
                  type="text"
                  value={row.src}
                  onChange={(e) => update(index, { src: e.target.value })}
                  placeholder="/fonts/brand.woff2"
                  aria-label={t('file_label', { font: label })}
                  autoComplete="off"
                  spellCheck={false}
                  className={cn(inputClass, 'w-full min-w-0 font-mono sm:col-span-4')}
                />
                <input
                  type="text"
                  value={row.weight}
                  onChange={(e) => update(index, { weight: e.target.value })}
                  placeholder={t('weight_placeholder')}
                  aria-label={t('weight_label', { font: label })}
                  autoComplete="off"
                  spellCheck={false}
                  className={cn(inputClass, 'w-full min-w-0 sm:col-span-2')}
                />
                <select
                  value={row.style}
                  onChange={(e) => update(index, { style: e.target.value })}
                  aria-label={t('style_label', { font: label })}
                  className={cn(inputClass, 'w-full min-w-0 sm:col-span-2')}
                >
                  <option value="">{t('style_normal', { value: 'normal' })}</option>
                  <option value="italic">italic</option>
                  <option value="oblique">oblique</option>
                </select>
                <input
                  type="text"
                  value={row.unicodeRange}
                  onChange={(e) => update(index, { unicodeRange: e.target.value })}
                  placeholder={t('unicode_range_placeholder')}
                  aria-label={t('unicode_range_label', { font: label })}
                  autoComplete="off"
                  spellCheck={false}
                  className={cn(inputClass, 'w-full min-w-0 font-mono sm:col-span-2')}
                />
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => onChange(rows.filter((_, i) => i !== index))}
                aria-label={t('remove_label', { font: label })}
                title={tAdminCommon('remove')}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
            {checked && 'error' in checked && (
              <p className="text-sm text-destructive" role="alert">{checked.error}</p>
            )}
            {checked && 'face' in checked && (
              <FontSample
                key={`${checked.face.src}|${checked.face.weight ?? ''}|${checked.face.style ?? ''}`}
                face={checked.face}
                index={index}
              />
            )}
          </div>
        );
      })}
      <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={() => onChange([...rows, { ...EMPTY_THEME_FONT_ROW }])}>
        <Plus className="h-4 w-4" />
        {t('add')}
      </Button>
    </div>
  );
}

type SampleState = 'loading' | 'loaded' | 'failed';

/**
 * A line of text in the font file. Loaded under a name of its own, so a face
 * that isn't saved yet never changes what the family looks like elsewhere.
 */
function FontSample({ face, index }: { face: ThemeFontFace; index: number }) {
  const t = useTranslations('admin.fonts');
  const [state, setState] = useState<SampleState>('loading');
  const name = `bulwark-font-sample-${index}`;
  const weight = face.weight ?? 'normal';
  const style = face.style ?? 'normal';

  // Keyed on the file, weight and style by the list, so a changed file starts
  // over at 'loading'.
  useEffect(() => {
    let font: FontFace | null = null;
    let cancelled = false;
    const timer = setTimeout(() => {
      // Nothing to try the file with: show the sample in the fallback font.
      if (typeof FontFace === 'undefined' || !document.fonts) {
        setState('loaded');
        return;
      }
      try {
        font = new FontFace(name, `url(${JSON.stringify(withBasePath(face.src))})`, { weight, style });
      } catch {
        setState('failed');
        return;
      }
      font.load().then(
        (loaded) => {
          if (cancelled) return;
          document.fonts.add(loaded);
          setState('loaded');
        },
        () => { if (!cancelled) setState('failed'); },
      );
    }, LOAD_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (font) document.fonts.delete(font);
    };
  }, [name, face.src, weight, style]);

  if (state === 'failed') {
    return (
      <p className="text-sm text-destructive" role="alert">
        {t('load_failed', { src: face.src })}
      </p>
    );
  }
  // A weight range (a variable font) draws the sample at 400, or as close as the range allows.
  const [low, high = low] = /^\d/.test(weight) ? weight.split(' ').map(Number) : [];
  const sampleWeight = low === undefined ? weight : String(Math.min(Math.max(400, low), high));
  return (
    <p
      className={cn('text-lg text-foreground', state === 'loading' && 'opacity-50')}
      style={{ fontFamily: `"${name}", var(--font-sans)`, fontWeight: sampleWeight, fontStyle: style }}
      aria-busy={state === 'loading'}
    >
      {SAMPLE}
    </p>
  );
}
