"use client";

import { useState, type FocusEvent, type PointerEvent } from 'react';
import type { MailLayout } from '@/stores/settings-state';
import { LayoutSketch } from './theme-preview';
import type { SketchShell } from './window-sketch';

/**
 * Which option a preview draws: the one under the pointer, else the one with
 * keyboard focus, else the selected one. Spread `handlers` on an element
 * around the option buttons; each button carries `data-option-value`.
 */
export function useOptionPreview<T extends string>(selected: T) {
  const [hovered, setHovered] = useState<T | null>(null);
  const [focused, setFocused] = useState<T | null>(null);
  const optionOf = (target: EventTarget | null): T | null => {
    if (!(target instanceof Element)) return null;
    const value = target.closest<HTMLElement>('[data-option-value]')?.dataset.optionValue;
    return (value as T | undefined) ?? null;
  };
  return {
    shown: hovered ?? focused ?? selected,
    handlers: {
      onPointerOver: (e: PointerEvent) => setHovered(optionOf(e.target)),
      onPointerLeave: () => setHovered(null),
      onFocus: (e: FocusEvent) => setFocused(optionOf(e.target)),
      onBlur: () => setFocused(null),
    },
  };
}

/**
 * What stands under a layout choice: the shown option's name, one line on what
 * it does, and the drawing. Screen readers hear only the selected option's
 * name, when it changes; hovering to compare doesn't talk over them.
 */
export function LayoutPreview({
  testId,
  option,
  title,
  description,
  selectedTitle,
  shell,
  mail,
}: {
  testId: string;
  /** The option drawn: see useOptionPreview. */
  option: string;
  title: string;
  description: string;
  selectedTitle: string;
  shell: SketchShell;
  mail: MailLayout;
}) {
  return (
    <>
      <div className="mt-3" data-testid={testId} data-option={option} aria-hidden="true">
        <div className="aspect-[16/10] overflow-hidden rounded-md border border-border">
          <LayoutSketch shell={shell} mail={mail} />
        </div>
        <div className="mt-2 text-sm font-medium text-foreground">{title}</div>
        <div className="mt-0.5 min-h-[2lh] text-xs text-muted-foreground">{description}</div>
      </div>
      <p className="sr-only" aria-live="polite" data-testid={`${testId}-status`}>{selectedTitle}</p>
    </>
  );
}
