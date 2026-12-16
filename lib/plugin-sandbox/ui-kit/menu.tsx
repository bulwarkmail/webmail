'use client';

// The kit's Menu: a button that opens a list of actions, as the app's ⋮
// menus (components/ui/context-menu.tsx). In a plugin frame the host draws
// the list (components/plugins/plugin-floating-menu.tsx), outside the frame,
// so the frame's edge never clips it, and on a phone as a sheet from the
// bottom. Only the items' text, icon names and flags go to the host; a pick
// comes back as the item's id and runs its onSelect here. Outside a frame
// (tests, a page without the host) the kit draws the list itself.

import * as React from 'react';
import { cn } from '@/lib/cn';
import { Button as AppButton } from '@/components/ui/button';
import { Check } from '@/components/icons';
import { Icon } from './components';
import { closeFloatingMenu, isFloatingDropdownSupported, openFloatingMenu, type FloatingMenuItem } from './floating-dropdown-bridge';
import { kitString } from './kit-strings';
import { KIT_HIT_AREA } from './kit-shared';

export interface KitMenuItem {
  /** Names the item to onSelect; the position in the list when left out. */
  id?: string;
  label?: string;
  /** An app icon name. */
  icon?: string;
  /** `check`: on or off; `radio`: one of a group; `separator`: a line; `header`: a group's name. Default `item`. */
  kind?: 'item' | 'check' | 'radio' | 'separator' | 'header';
  checked?: boolean;
  /** Deletes or removes something: drawn in red when pointed at. */
  danger?: boolean;
  disabled?: boolean;
  /** A second line under the label, e.g. why it is disabled. */
  hint?: string;
  /** The key that does the same, e.g. "Ctrl+Shift+K". Hidden on touch screens. */
  shortcut?: string;
  onSelect?: () => void;
}

export interface KitMenuProps {
  items: KitMenuItem[];
  /** The menu's name, and the name of its button when the button shows only an icon; "More" in the app language by default. */
  label?: string;
  /** Called with the picked item's id, after the item's own onSelect. */
  onSelect?: (id: string) => void;
  /** The button's icon; a vertical ⋮ by default. */
  icon?: string;
  /** Text on the button; without it the button shows only the icon. */
  text?: React.ReactNode;
  /** `toolbar`: a toolbar's ghost button (default); `row`: a list row's action; `button`: an outlined button. */
  variant?: 'toolbar' | 'row' | 'button';
  /** Line the list up with the button's start or end (default end). */
  align?: 'start' | 'end';
  disabled?: boolean;
}

let menuSeq = 0;
/** After the host closed the list: a click on the button that follows closes, it doesn't open again. */
const REOPEN_GUARD_MS = 400;

function idsOf(items: KitMenuItem[]): string[] {
  return items.map((item, i) => (typeof item.id === 'string' && /^[\w:.-]{1,100}$/.test(item.id) ? item.id : `i${i}`));
}

/**
 * A button that opens a list of actions, drawn as the app's menus: rows with
 * icons, ticks for check items, separators, group names, red for what
 * deletes. The keyboard works as in the app's menus: ↑ ↓ Home End move,
 * Enter picks, Escape closes and goes back to the button.
 */
export function Menu({ items, label: labelProp, onSelect, icon = 'dots-vertical', text, variant = 'toolbar', align = 'end', disabled = false }: KitMenuProps) {
  const label = labelProp ?? kitString('more');
  const [open, setOpen] = React.useState(false);
  const [menuId] = React.useState(() => `kit-menu-${++menuSeq}`);
  const buttonRef = React.useRef<HTMLButtonElement>(null);
  const closedAt = React.useRef(0);
  const ids = idsOf(items);
  const itemsRef = React.useRef({ items, ids, onSelect });
  itemsRef.current = { items, ids, onSelect };
  const hosted = isFloatingDropdownSupported();

  const pick = React.useCallback((id: string) => {
    const { items: list, ids: idList, onSelect: cb } = itemsRef.current;
    const index = idList.indexOf(id);
    const item = index >= 0 ? list[index] : undefined;
    if (!item || item.disabled || item.kind === 'separator' || item.kind === 'header') return;
    setOpen(false);
    item.onSelect?.();
    cb?.(id);
  }, []);

  // Hand the list to the host while it is open; close it there when the
  // menu goes away.
  React.useEffect(() => {
    if (!open || !hosted) return;
    const r = buttonRef.current?.getBoundingClientRect();
    if (!r) return;
    const serial: FloatingMenuItem[] = itemsRef.current.items.map((item, i) => ({
      id: itemsRef.current.ids[i],
      kind: item.kind ?? 'item',
      ...(item.label !== undefined ? { label: String(item.label) } : {}),
      ...(item.icon ? { icon: item.icon } : {}),
      ...(item.hint ? { hint: String(item.hint) } : {}),
      ...(item.shortcut ? { shortcut: String(item.shortcut) } : {}),
      ...(item.checked ? { checked: true } : {}),
      ...(item.danger ? { danger: true } : {}),
      ...(item.disabled ? { disabled: true } : {}),
    }));
    const stop = openFloatingMenu({
      id: menuId,
      rect: { left: Math.round(r.left), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) },
      align,
      label,
      items: serial,
    }, (event) => {
      if (event.type === 'select') pick(event.itemId);
      else {
        closedAt.current = Date.now();
        setOpen(false);
      }
    });
    return () => {
      stop();
      closeFloatingMenu(menuId);
    };
  }, [open, hosted, menuId, align, label, pick]);

  const toggle = () => {
    if (disabled) return;
    if (open) { setOpen(false); return; }
    if (Date.now() - closedAt.current < REOPEN_GUARD_MS) return;
    setOpen(true);
  };

  const triggerProps = {
    ref: buttonRef,
    type: 'button' as const,
    disabled,
    'aria-haspopup': 'menu' as const,
    'aria-expanded': open,
    'aria-controls': open && !hosted ? menuId : undefined,
    onClick: toggle,
    onKeyDown: (e: React.KeyboardEvent) => {
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !open) {
        e.preventDefault();
        toggle();
      }
    },
  };

  const trigger = variant === 'row' ? (
    <button
      {...triggerProps}
      aria-label={text ? undefined : label}
      title={text ? undefined : label}
      className={cn('bk inline-flex items-center gap-1 p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-foreground/10 transition-all focus-visible:outline-hidden', KIT_HIT_AREA, open && 'bg-foreground/10 text-foreground')}
    >
      <Icon name={icon} />
      {text && <span className="text-sm">{text}</span>}
    </button>
  ) : (
    <AppButton
      {...triggerProps}
      variant={variant === 'button' ? 'outline' : 'ghost'}
      size={text ? 'sm' : 'icon'}
      aria-label={text ? undefined : label}
      title={text ? undefined : label}
      className={cn('bk shrink-0', text ? 'gap-1.5 px-2.5 h-8' : 'h-8 w-8', open && 'bg-accent text-accent-foreground')}
    >
      <Icon name={icon} />
      {text && <span>{text}</span>}
    </AppButton>
  );

  return (
    <span className="bk relative inline-flex">
      {trigger}
      {open && !hosted && (
        <InFrameMenu
          id={menuId}
          label={label}
          items={items}
          ids={ids}
          align={align}
          onPick={pick}
          onClose={(refocus) => {
            setOpen(false);
            if (refocus) buttonRef.current?.focus();
          }}
          trigger={buttonRef}
        />
      )}
    </span>
  );
}

// The look of components/ui/context-menu.tsx, written out for the kit's CSS.
const PANEL_CLASS = 'bg-background rounded-md shadow-lg border border-border';
const ITEM_CLASS = 'w-full px-3 py-1.5 text-sm text-start flex items-center gap-2 large-targets:min-h-11 transition-colors duration-150 focus:outline-none focus-visible:bg-muted hover:bg-muted cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-transparent';

/** The menu drawn in the frame, where no host draws it. */
function InFrameMenu({ id, label, items, ids, align, onPick, onClose, trigger }: {
  id: string; label: string; items: KitMenuItem[]; ids: string[]; align: 'start' | 'end';
  onPick: (id: string) => void; onClose: (refocus: boolean) => void; trigger: React.RefObject<HTMLButtonElement | null>;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const rows = () => Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)') ?? []);
  React.useEffect(() => {
    rows()[0]?.focus();
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !trigger.current?.contains(t)) onClose(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div
      ref={ref}
      id={id}
      role="menu"
      aria-label={label}
      aria-orientation="vertical"
      tabIndex={-1}
      onKeyDown={(e) => {
        const list = rows();
        const at = list.indexOf(document.activeElement as HTMLButtonElement);
        const go = (i: number) => { e.preventDefault(); list[(i + list.length) % list.length]?.focus(); };
        if (e.key === 'ArrowDown') go(at + 1);
        else if (e.key === 'ArrowUp') go(at - 1);
        else if (e.key === 'Home') go(0);
        else if (e.key === 'End') go(list.length - 1);
        else if (e.key === 'Escape') { e.preventDefault(); onClose(true); }
        else if (e.key === 'Tab') onClose(false);
      }}
      className={cn('absolute top-full z-50 mt-1 py-1 w-max min-w-[11.25rem] max-w-[22rem] max-h-80 overflow-y-auto', align === 'end' ? 'end-0' : 'start-0', PANEL_CLASS)}
    >
      {items.map((item, i) => <MenuRow key={ids[i]} item={item} onPick={() => onPick(ids[i])} />)}
    </div>
  );
}

function MenuRow({ item, onPick }: { item: KitMenuItem; onPick: () => void }) {
  const kind = item.kind ?? 'item';
  if (kind === 'separator') return <div className="h-px bg-border my-1" role="separator" />;
  if (kind === 'header') return <div className="px-3 pt-2 pb-1 text-xs font-medium text-muted-foreground">{item.label}</div>;
  const checkable = kind === 'check' || kind === 'radio';
  const danger = item.danger && !item.disabled;
  return (
    <button
      type="button"
      role={kind === 'radio' ? 'menuitemradio' : kind === 'check' ? 'menuitemcheckbox' : 'menuitem'}
      aria-checked={checkable ? item.checked === true : undefined}
      disabled={item.disabled}
      tabIndex={-1}
      onClick={onPick}
      className={cn(ITEM_CLASS, danger && 'hover:bg-destructive/10 hover:text-destructive focus-visible:bg-destructive/10 focus-visible:text-destructive')}
    >
      {checkable && !item.icon ? (
        <span className="w-4 h-4 shrink-0 flex items-center justify-center" aria-hidden="true">{item.checked && <Check className="w-4 h-4" />}</span>
      ) : item.icon ? (
        <Icon name={item.icon} className={cn(danger && 'text-destructive')} />
      ) : null}
      {item.hint ? (
        <span className="flex-1 min-w-0">
          <span className="block">{item.label}</span>
          <span className="block text-xs text-muted-foreground">{item.hint}</span>
        </span>
      ) : (
        <span className="flex-1 min-w-0 [overflow-wrap:anywhere]">{item.label}</span>
      )}
      {item.shortcut && <kbd className="ms-auto shrink-0 rounded border border-border px-1.5 font-sans text-[0.6875rem] leading-4 text-muted-foreground pointer-coarse:hidden">{item.shortcut}</kbd>}
      {checkable && item.icon && <Check className={cn('w-4 h-4 shrink-0', !item.checked && 'invisible')} aria-hidden="true" />}
    </button>
  );
}

