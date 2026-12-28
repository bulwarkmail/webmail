"use client";

import { createElement, forwardRef, useSyncExternalStore } from 'react';
import type { IconProps, TablerIcon } from '@tabler/icons-react';

export type IconStyle = 'outline' | 'filled';

let currentStyle: IconStyle = 'outline';
let filledMap: Record<string, TablerIcon> | null = null;
let loadPromise: Promise<void> | null = null;
let version = 0;
const listeners = new Set<() => void>();

function notify(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const getSnapshot = () => version;
const getServerSnapshot = () => 0;

function ensureFilledLoaded(): void {
  if (filledMap || loadPromise) return;
  loadPromise = import('./filled')
    .then((mod) => {
      filledMap = mod.FILLED_ICONS;
      if (currentStyle === 'filled') notify();
    })
    .catch(() => {
      loadPromise = null;
    });
}

/**
 * Switches the icon style for all icons exported from components/icons.
 * The filled icon chunk is fetched lazily on the first switch to 'filled',
 * so the default 'outline' bundle pays nothing for it.
 */
export function setIconStyle(style: IconStyle): void {
  if (style === currentStyle) {
    if (style === 'filled' && !filledMap) ensureFilledLoaded();
    return;
  }
  currentStyle = style;
  if (style === 'filled') ensureFilledLoaded();
  notify();
}

/** Current active style (for tests). */
export function getIconStyle(): IconStyle {
  return currentStyle;
}

/** Whether the lazy filled icon module has finished loading (for tests). */
export function isFilledPackLoaded(): boolean {
  return filledMap !== null;
}

/**
 * Wraps an outline Tabler icon so it renders the matching filled variant when
 * `iconStyle === 'filled'` and the lazy filled pack has loaded.
 */
export function withFilled(name: string, Outline: TablerIcon): TablerIcon {
  const Wrapped = forwardRef<SVGSVGElement, IconProps>(function StyleAwareIcon(props, ref) {
    useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
    const Active = currentStyle === 'filled' && filledMap?.[name] ? filledMap[name] : Outline;
    return createElement(Active, { ...props, ref });
  });
  Wrapped.displayName = name;
  return Wrapped as unknown as TablerIcon;
}
