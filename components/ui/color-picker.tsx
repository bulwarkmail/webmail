'use client';

import { useId, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { useTranslations } from 'next-intl';
import { parseColor } from '@/lib/color-transform';
import { parseHexInput, toHex, toHSV, type HSV } from '@/lib/picker-color';
import { AnchoredPopover, useIsPhoneViewport, type PopoverAnchorRect } from './anchored-popover';
import { Button } from './button';
import { Dialog } from './dialog';

interface ColorPickerProps {
  label: string;
  value: string;
  anchorRect: PopoverAnchorRect;
  anchorRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onSave: (hex: string) => void;
  /** A temporary preview, removed automatically on cancel or unmount. */
  preview?: (hex: string) => ReactNode;
}

const field = 'h-9 min-w-0 w-full rounded-md border border-input bg-background px-1 text-center font-mono text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring';
const handle = 'pointer-events-none absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white outline outline-1 outline-black';

/** A continuous colour plane, with independently keyboard-adjustable S and V axes. */
function ColorPlane({ hsv, change }: { hsv: HSV; change: (next: HSV) => void }) {
  const t = useTranslations('color_picker');
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const clamp = (n: number) => Math.min(1, Math.max(0, n));
    change({ ...hsv, s: clamp((event.clientX - rect.left) / rect.width), v: 1 - clamp((event.clientY - rect.top) / rect.height) });
  };
  return (
    <div dir="ltr" className="space-y-2">
      <div
        className="relative h-40 touch-none cursor-crosshair rounded-md focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring"
        style={{
          backgroundColor: `hsl(${hsv.h} 100% 50%)`,
          backgroundImage: 'linear-gradient(to top, black, transparent), linear-gradient(to right, white, transparent)',
        }}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          move(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) move(event);
        }}
      >
        {(['s', 'v'] as const).map((axis) => (
          <input
            key={axis}
            type="range"
            className="sr-only"
            aria-label={axis === 's' ? t('saturation') : t('brightness')}
            aria-valuetext={`${Math.round(hsv[axis] * 100)}%`}
            min={0}
            max={100}
            value={Math.round(hsv[axis] * 100)}
            onChange={(event) => change({ ...hsv, [axis]: event.target.valueAsNumber / 100 })}
          />
        ))}
        <span className={handle} style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%` }} />
      </div>
      <div className="relative flex h-8 items-center rounded-sm focus-within:outline-2 focus-within:outline-ring">
        <div className="h-3 w-full rounded-sm" style={{ backgroundImage: 'linear-gradient(to right, red, yellow, lime, cyan, blue, magenta, red)' }} />
        <input
          className="absolute inset-0 h-full w-full cursor-pointer touch-none opacity-0"
          type="range"
          aria-label={t('hue')}
          aria-valuetext={`${Math.round(hsv.h)}°`}
          min={0}
          max={360}
          value={Math.round(hsv.h)}
          onChange={(event) => change({ ...hsv, h: event.target.valueAsNumber })}
        />
        <span className={handle} style={{ left: `${hsv.h / 3.6}%`, top: '50%', backgroundColor: `hsl(${hsv.h} 100% 50%)` }} />
      </div>
    </div>
  );
}

export function ColorPicker({ value, label, anchorRect, anchorRef, onClose, onSave, preview }: ColorPickerProps) {
  const t = useTranslations('common');
  const colors = useTranslations('flag_colors');
  const keywords = useTranslations('settings.keywords');
  const reset = useTranslations('settings.themes.custom_tokens');
  const phone = useIsPhoneViewport();
  const hexRef = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const hexId = useId();
  const [hsv, setHSV] = useState(() => toHSV(value));
  const [code, setCode] = useState(value);
  const [empty, setEmpty] = useState<string | null>(null);
  const hex = toHex(hsv);
  const rgb = parseColor(hex)!;
  const invalid = !parseHexInput(code);

  function change(next: HSV) {
    setEmpty(null);
    setHSV(next);
    setCode(toHex(next));
  }

  function save() {
    if (invalid || empty) return;
    if (hex !== value) onSave(hex);
    onClose();
    anchorRef.current?.focus({ preventScroll: true });
  }

  const controls = (
    <div className="space-y-2">
      <ColorPlane hsv={hsv} change={change} />
      <div dir="ltr" className="grid grid-cols-[2fr_repeat(3,1fr)] items-end gap-2 text-xs text-muted-foreground">
        <div className="min-w-0 space-y-1">
          <span className="flex items-center justify-between">
            <label htmlFor={hexId}>Hex</label>
            <button type="button" className="flex h-5 w-12 overflow-hidden rounded-sm outline outline-1 outline-input focus-visible:outline-2 focus-visible:outline-ring" title={`${reset('reset_one')} (${value})`} aria-label={`${reset('reset_one')} (${value})`} onClick={() => change(toHSV(value))}>
              <span className="flex-1" style={{ backgroundColor: value }} />
              <span className="flex-1" style={{ backgroundColor: hex }} />
            </button>
          </span>
          <input
            id={hexId}
            ref={hexRef}
            type="text"
            value={code}
            className={field}
            maxLength={7}
            spellCheck={false}
            autoComplete="off"
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? errorId : undefined}
            onChange={(event) => {
              const next = event.target.value;
              setCode(next);
              const normalized = parseHexInput(next);
              if (normalized) setHSV(toHSV(normalized, hsv));
            }}
            onBlur={() => { if (!invalid) setCode(hex); }}
          />
        </div>
        {(['r', 'g', 'b'] as const).map((channel, index) => (
          <label key={channel} className="min-w-0 space-y-1 text-center">
            <span className="block leading-5">{channel.toUpperCase()}</span>
            <input
              type="number"
              inputMode="numeric"
              min={0}
              max={255}
              aria-label={colors((['red', 'green', 'blue'] as const)[index])}
              className={field + ' [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none'}
              value={empty === channel ? '' : rgb[channel]}
              onBlur={() => setEmpty(null)}
              onChange={(event) => {
                if (!event.target.value) { setEmpty(channel); return; }
                const n = Math.round(Math.min(255, Math.max(0, event.target.valueAsNumber)));
                const next = { ...rgb, [channel]: n };
                change(toHSV(`rgb(${next.r},${next.g},${next.b})`, hsv));
              }}
            />
          </label>
        ))}
      </div>
      {invalid && <p role="alert" id={errorId} className="text-xs text-destructive">{keywords('invalid_color')}</p>}
    </div>
  );

  const footer = (
    <>
      <Button type="button" variant="ghost" size="sm" onClick={() => { onClose(); anchorRef.current?.focus({ preventScroll: true }); }}>{t('cancel')}</Button>
      <Button type="submit" size="sm" className="shadow-none hover:shadow-none" disabled={invalid || !!empty}>{t('save')}</Button>
    </>
  );

  return (
    <>
      {hex !== value && preview?.(hex)}
      {phone ? (
        <Dialog isOpen inPage size="sm" title={label} className="shadow-none" onClose={onClose} footer={footer} onSubmit={(event) => { event.preventDefault(); save(); }}>
          <div className="pt-4">{controls}</div>
        </Dialog>
      ) : (
        <AnchoredPopover anchorRect={anchorRect} anchorRef={anchorRef} initialFocus={hexRef} label={label} width={312} align="center" onClose={onClose} className="shadow-none">
          <form
            className="max-h-[calc(100dvh-2rem)] space-y-3 overflow-y-auto p-4"
            onSubmit={(event) => { event.stopPropagation(); event.preventDefault(); save(); }}
          >
            <div className="text-sm font-medium">{label}</div>
            {controls}
            <div className="flex justify-end gap-2">{footer}</div>
          </form>
        </AnchoredPopover>
      )}
    </>
  );
}
