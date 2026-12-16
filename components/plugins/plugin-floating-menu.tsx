'use client';

// The kit's Menu, drawn by the host for a plugin frame
// (lib/plugin-sandbox/ui-kit/menu.tsx sends its items). Drawn in the app's
// document, so the frame's edge never clips it, and with the app's menu rows
// (context-menu.tsx), so it is one of the app's menus to look at and to the
// keyboard: the focus moves to its first row, ↑ ↓ Home End and type-ahead
// move, Enter picks, Escape and Tab close it and give the focus back to the
// frame.
//
// It keeps to the frame like the Combobox list (plugin-iframe-slot.tsx): it
// opens only while the user is in the frame, it is placed in the part of the
// window the frame takes up plus its own height, never over a part of the
// app marked as never covered, and its first row names the plugin. On a
// phone it is a sheet from the bottom over a dimmed page, as the app's own
// pickers there, named the same way. Only text, icon names and flags come
// from the plugin (floating-menu-sanitize.ts); a pick goes back as the
// item's id.

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import { Check, Puzzle } from '@/components/icons';
import { iconForName } from '@/components/icons/named';
import { CONTEXT_MENU_ITEM_CLASS, CONTEXT_MENU_PANEL_CLASS, MenuShortcut, menuLevelItems, typeAheadTarget } from '@/components/ui/context-menu';
import type { FloatingMenuItem, FloatingDropdownRect } from '@/lib/plugin-sandbox/protocol';
import { cn } from '@/lib/cn';

export interface FloatingMenuState {
  id: string;
  rect: FloatingDropdownRect;
  align?: 'start' | 'end';
  label?: string;
  items: FloatingMenuItem[];
}

/** Where a list for the frame may go (plugin-iframe-slot.tsx placeForFrame), or null. */
export type PlaceForFrame = (anchor: FloatingDropdownRect, rows: number, height: number) => { left: number; width: number; top?: number; bottom?: number; maxHeight: number } | null;

/** Below this window width the menu is a sheet from the bottom (the app's phone layout, globals.css `desk`). */
export const MENU_SHEET_BELOW = 600;
const TYPE_AHEAD_MS = 700;

export function PluginFloatingMenu({ menu, pluginName, layer, place, onSelect, onDismiss }: {
  menu: FloatingMenuState;
  pluginName: string;
  /** Where the menu is drawn: the plugin dialog's layer the frame is in, else the body. */
  layer: HTMLElement;
  place: PlaceForFrame;
  onSelect: (itemId: string) => void;
  /** `refocus`: the menu closed by a key, the focus goes back to the frame. */
  onDismiss: (refocus: boolean) => void;
}) {
  const t = useTranslations('plugins.dialog');
  const tSurfaces = useTranslations('plugin_surfaces');
  const ref = useRef<HTMLDivElement>(null);
  const sheet = typeof window !== 'undefined' && window.innerWidth < MENU_SHEET_BELOW;
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; maxHeight: number } | null>(null);
  const typed = useRef({ text: '', at: 0 });
  const dismissRef = useRef(onDismiss);
  useEffect(() => { dismissRef.current = onDismiss; });

  // Placed once it is measured: as wide as its rows, lined up with the
  // trigger's start or end edge, within the frame's part of the window.
  useLayoutEffect(() => {
    if (sheet) return;
    const node = ref.current;
    if (!node) return;
    const measured = node.getBoundingClientRect();
    const width = Math.ceil(measured.width);
    // Its full height, also when an earlier placement capped it.
    const height = Math.ceil(Math.max(measured.height, node.scrollHeight));
    const rtl = getComputedStyle(node).direction === 'rtl';
    const atEnd = (menu.align === 'end') !== rtl;
    const anchor: FloatingDropdownRect = { ...menu.rect, left: atEnd ? menu.rect.left + menu.rect.width - width : menu.rect.left, width };
    const placed = place(anchor, menu.items.filter((i) => i.kind !== 'separator').length, height);
    if (!placed) {
      dismissRef.current(false);
      return;
    }
    setPos({ left: placed.left, top: placed.top, bottom: placed.bottom, maxHeight: placed.maxHeight });
  }, [menu, place, sheet]);

  // The focus goes to the first row once it shows.
  const shown = sheet || pos !== null;
  useEffect(() => {
    if (!shown || !ref.current) return;
    menuLevelItems(ref.current)[0]?.focus({ preventScroll: true });
  }, [shown]);

  // Closes on a press outside it, on scrolling and resizing (a popover only),
  // and when the focus leaves it (a click back into the frame).
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) dismissRef.current(false);
    };
    const onScroll = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) dismissRef.current(false);
    };
    const onResize = () => dismissRef.current(false);
    document.addEventListener('pointerdown', onDown, true);
    if (!sheet) {
      window.addEventListener('scroll', onScroll, true);
      window.addEventListener('resize', onResize);
    }
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [sheet]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const level = ref.current;
    if (!level) return;
    // The menu owns the keyboard while it is open: no app shortcut sees these keys.
    e.stopPropagation();
    const rows = menuLevelItems(level);
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => {
      e.preventDefault();
      rows[(i + rows.length) % rows.length]?.focus({ preventScroll: true });
    };
    if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at < 0 ? rows.length - 1 : at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(rows.length - 1);
    else if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      onDismiss(true);
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== ' ') {
      const now = Date.now();
      typed.current = { text: (now - typed.current.at < TYPE_AHEAD_MS ? typed.current.text : '') + e.key.toLowerCase(), at: now };
      typeAheadTarget(rows, rows[at] ?? null, typed.current.text)?.focus({ preventScroll: true });
    }
  };

  const onBlur = (e: React.FocusEvent<HTMLDivElement>) => {
    // The focus went somewhere else than another row (into the frame, the page).
    if (e.relatedTarget && ref.current?.contains(e.relatedTarget as Node)) return;
    setTimeout(() => {
      if (ref.current && !ref.current.contains(document.activeElement)) dismissRef.current(false);
    }, 0);
  };

  const source = (
    // Whose menu it is, in a row the plugin's text can't change.
    <div aria-hidden="true" data-plugin-menu-source="" className="flex items-center gap-1 border-b border-border px-3 py-1 mb-1 text-[0.6875rem] text-muted-foreground">
      <Puzzle className="h-3 w-3 flex-shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate">{t('from_plugin', { name: pluginName })}</span>
    </div>
  );

  const rows = menu.items.map((item) => <MenuRow key={item.id} item={item} sheet={sheet} onPick={() => onSelect(item.id)} />);
  const menuProps = {
    ref,
    role: 'menu' as const,
    'aria-label': menu.label ? tSurfaces('dropdown_list_labelled', { label: menu.label, name: pluginName }) : tSurfaces('dropdown_list', { name: pluginName }),
    'aria-orientation': 'vertical' as const,
    tabIndex: -1,
    'data-plugin-menu': menu.id,
    onKeyDown,
    onBlur,
  };

  if (sheet) {
    return createPortal(
      <>
        <div aria-hidden="true" className="fixed inset-0 z-[99989] bg-black/50 animate-in fade-in duration-150" onClick={() => onDismiss(false)} />
        <div
          {...menuProps}
          className="fixed inset-x-0 bottom-0 z-[99990] max-h-[70dvh] overflow-y-auto rounded-t-xl border-t border-border bg-background text-foreground pt-1 pb-[max(0.5rem,env(safe-area-inset-bottom))] outline-none animate-in slide-in-from-bottom-4 duration-150"
        >
          {source}
          {rows}
        </div>
      </>,
      document.body,
    );
  }

  return createPortal(
    <div
      {...menuProps}
      style={{
        position: 'fixed',
        left: pos ? `${pos.left}px` : 0,
        top: pos?.top !== undefined ? `${pos.top}px` : pos ? undefined : 0,
        bottom: pos?.bottom !== undefined ? `${pos.bottom}px` : undefined,
        maxHeight: pos ? `${pos.maxHeight}px` : undefined,
        visibility: pos ? 'visible' : 'hidden',
        // With the Combobox list: under the toasts, so a toast naming its plugin stays readable.
        zIndex: 99990,
      }}
      className={cn('w-max min-w-[180px] max-w-[min(22rem,calc(100vw-20px))] overflow-y-auto py-1 text-foreground outline-none', CONTEXT_MENU_PANEL_CLASS)}
    >
      {source}
      {rows}
    </div>,
    layer,
  );
}

function MenuRow({ item, sheet, onPick }: { item: FloatingMenuItem; sheet: boolean; onPick: () => void }) {
  if (item.kind === 'separator') return <div className="h-px bg-border my-1" role="separator" />;
  if (item.kind === 'header') {
    return <div data-context-menu-header="" className="px-3 pt-2 pb-1 text-xs font-medium text-muted-foreground">{item.label}</div>;
  }
  const Glyph = item.icon ? iconForName(item.icon) : null;
  const checkable = item.kind === 'check' || item.kind === 'radio';
  const danger = item.danger && !item.disabled;
  return (
    <button
      type="button"
      role={item.kind === 'radio' ? 'menuitemradio' : checkable ? 'menuitemcheckbox' : 'menuitem'}
      aria-checked={checkable ? item.checked === true : undefined}
      disabled={item.disabled}
      tabIndex={-1}
      onClick={(e) => {
        e.stopPropagation();
        if (!item.disabled) onPick();
      }}
      className={cn(
        CONTEXT_MENU_ITEM_CLASS,
        sheet && 'min-h-11',
        danger && 'hover:bg-destructive/10 hover:text-destructive focus-visible:bg-destructive/10 focus-visible:text-destructive',
      )}
    >
      {checkable && !Glyph ? (
        <span className="w-4 h-4 shrink-0 flex items-center justify-center" aria-hidden="true">{item.checked && <Check className="w-4 h-4" />}</span>
      ) : Glyph ? (
        <Glyph className={cn('w-4 h-4 flex-shrink-0', danger && 'text-destructive')} aria-hidden="true" />
      ) : null}
      {item.hint ? (
        <span className="flex-1 min-w-0">
          <span className="block" data-menu-label="">{item.label}</span>
          <span className="block text-xs text-muted-foreground">{item.hint}</span>
        </span>
      ) : (
        <span className="flex-1 min-w-0 [overflow-wrap:anywhere]" data-menu-label="">{item.label}</span>
      )}
      {item.shortcut && <MenuShortcut keys={item.shortcut} />}
      {checkable && Glyph && <Check className={cn('w-4 h-4 shrink-0', !item.checked && 'invisible')} aria-hidden="true" />}
    </button>
  );
}
