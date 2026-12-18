'use client';

// The kit's ColorSwatchPicker (lazy.tsx loads this chunk on first use, with
// the colour names in every language).

import * as React from 'react';
import { cn } from '@/lib/cn';
import { kitExtraString } from './kit-strings-extra';
import { KIT_HIT_AREA } from './kit-shared';

// ─── Colour swatches ───────────────────────────────────────────

// The tag colours (stores/settings-keywords.ts KEYWORD_PALETTE_ROWS), with
// their dot classes written out so the kit's CSS has them.
const SWATCHES: { key: string; className: string }[][] = [
  [
    { key: 'red-light', className: 'bg-red-300' }, { key: 'orange-light', className: 'bg-orange-300' }, { key: 'amber-light', className: 'bg-amber-300' },
    { key: 'yellow-light', className: 'bg-yellow-300' }, { key: 'lime-light', className: 'bg-lime-300' }, { key: 'green-light', className: 'bg-green-300' },
    { key: 'teal-light', className: 'bg-teal-300' }, { key: 'cyan-light', className: 'bg-cyan-300' }, { key: 'blue-light', className: 'bg-blue-300' },
    { key: 'indigo-light', className: 'bg-indigo-300' }, { key: 'purple-light', className: 'bg-purple-300' }, { key: 'pink-light', className: 'bg-pink-300' },
    { key: 'gray-light', className: 'bg-gray-300' },
  ],
  [
    { key: 'red', className: 'bg-red-500' }, { key: 'orange', className: 'bg-orange-500' }, { key: 'amber', className: 'bg-amber-500' },
    { key: 'yellow', className: 'bg-yellow-500' }, { key: 'lime', className: 'bg-lime-500' }, { key: 'green', className: 'bg-green-500' },
    { key: 'teal', className: 'bg-teal-500' }, { key: 'cyan', className: 'bg-cyan-500' }, { key: 'blue', className: 'bg-blue-500' },
    { key: 'indigo', className: 'bg-indigo-500' }, { key: 'purple', className: 'bg-purple-500' }, { key: 'pink', className: 'bg-pink-500' },
    { key: 'gray', className: 'bg-gray-500' },
  ],
  [
    { key: 'red-dark', className: 'bg-red-700' }, { key: 'orange-dark', className: 'bg-orange-700' }, { key: 'amber-dark', className: 'bg-amber-700' },
    { key: 'yellow-dark', className: 'bg-yellow-700' }, { key: 'lime-dark', className: 'bg-lime-700' }, { key: 'green-dark', className: 'bg-green-700' },
    { key: 'teal-dark', className: 'bg-teal-700' }, { key: 'cyan-dark', className: 'bg-cyan-700' }, { key: 'blue-dark', className: 'bg-blue-700' },
    { key: 'indigo-dark', className: 'bg-indigo-700' }, { key: 'purple-dark', className: 'bg-purple-700' }, { key: 'pink-dark', className: 'bg-pink-700' },
    { key: 'gray-dark', className: 'bg-gray-700' },
  ],
];

/** "Red", "Red, light": a swatch's name for screen readers, in the app language. */
function swatchName(key: string): string {
  const [hue, shade] = key.split('-');
  const name = kitExtraString(hue as Parameters<typeof kitExtraString>[0]);
  if (shade === 'light') return kitExtraString('color_light', { color: name });
  if (shade === 'dark') return kitExtraString('color_dark', { color: name });
  return name;
}

/**
 * The tag colours as the app's tag settings offer them: three rows (lighter,
 * base, darker) of 13 hues, or only the base row with `rows="base"`. The
 * value is a colour key ("blue", "red-light"), the same keys the app stores
 * for a tag. The arrow keys move between swatches.
 */
export function ColorSwatchPickerImpl({ value, onChange, rows = 'all', label }: {
  value?: string | null;
  onChange: (key: string) => void;
  rows?: 'all' | 'base';
  /** The group's name for screen readers. */
  label?: string;
}) {
  const shown = rows === 'base' ? [SWATCHES[1]] : SWATCHES;
  const keys = shown.flat().map((s) => s.key);
  const focusKey = value && keys.includes(value) ? value : keys[0];
  const refs = React.useRef(new Map<string, HTMLButtonElement>());
  const move = (from: string, delta: number) => {
    const next = keys[(keys.indexOf(from) + delta + keys.length) % keys.length];
    refs.current.get(next)?.focus();
    onChange(next);
  };
  return (
    <div className="bk space-y-1.5" role="radiogroup" aria-label={label}>
      {shown.map((row, r) => (
        // One line of 13 at any width: on a phone the swatches get smaller instead of wrapping.
        <div key={r} className="grid grid-cols-[repeat(13,minmax(0,1.5rem))] gap-1.5">
          {row.map((s) => (
            <button
              key={s.key}
              ref={(el) => { if (el) refs.current.set(s.key, el); else refs.current.delete(s.key); }}
              type="button"
              role="radio"
              data-color={s.key}
              aria-checked={value === s.key}
              aria-label={swatchName(s.key)}
              tabIndex={s.key === focusKey ? 0 : -1}
              onClick={() => onChange(s.key)}
              onKeyDown={(e) => {
                const rtl = getComputedStyle(e.currentTarget).direction === 'rtl';
                const step = { ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1, ArrowDown: row.length, ArrowUp: -row.length }[e.key];
                if (step === undefined) return;
                e.preventDefault();
                move(s.key, step);
              }}
              className={cn(
                'w-full aspect-square rounded-full transition-transform hover:scale-110 focus-visible:outline-hidden',
                KIT_HIT_AREA,
                s.className,
                value === s.key && 'ring-2 ring-offset-2 ring-offset-background ring-foreground',
              )}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
