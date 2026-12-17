'use client';

// A plugin's panel on a phone: a view over the whole screen, the same frame
// the panel shows on a larger screen (with deviceType "mobile" and
// hostShowsTitle), under a header the host draws. The header is the host's
// and the frame can't draw over it: a back arrow, the panel's title, the
// plugin's name with the plugin mark, and the menu that turns the plugin off.
// Back, Escape (in the page or in the frame) and the phone's back gesture
// close it; the focus moves into it and goes back to what opened it.

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import { ArrowLeft, Puzzle } from '@/components/icons';
import { IconButton } from '@/components/ui/icon-button';
import { useFocusTrap } from '@/hooks/use-focus-trap';
import { useCloseOnBack } from '@/hooks/use-close-on-back';
import { cancelForPlugin } from '@/lib/plugin-sandbox/host-dialog';
import { usePluginStore } from '@/stores/plugin-store';
import { PluginDialogMenu } from './plugin-dialog-menu';
import { FocusGuardEnd, FocusGuardStart } from './frame-focus-guards';
import { useFrameEscape } from './use-frame-escape';
import { LIST_AVOID_ATTRIBUTE } from '@/lib/plugin-sandbox/list-avoid';
import { usePluginDisplayName } from '@/lib/plugin-sandbox/plugin-display';

/** Over the app's own phone screens (the composer and the event form at 50), under its dialogs (60). */
export const PLUGIN_PHONE_VIEW_Z = 59;

// A view opened from a menu entry: the entry is gone once the menu closes,
// so the focus goes back to the button that opened the menu.
let returnTo: HTMLElement | null = null;

/** Called by a menu entry that opens a view, with the entry: remembers the button of its menu. */
export function noteViewOpener(entry: Element | null): void {
  const menu = entry?.closest('[role="menu"]');
  const byId = menu?.id ? document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(menu.id)}"]`) : null;
  returnTo = byId ?? document.querySelector<HTMLElement>('[aria-haspopup][aria-expanded="true"]');
}

export interface PluginPhoneViewProps {
  pluginId: string;
  /** The panel's title; the plugin's name when it has none. */
  title?: string;
  /** Which slot it shows, for tests and the rig. */
  slot: string;
  onClose: () => void;
  /** The plugin's frame. */
  children: ReactNode;
}

export function PluginPhoneView({ pluginId, title, slot, onClose, children }: PluginPhoneViewProps) {
  const t = useTranslations('plugin_views');
  const tDialog = useTranslations('plugins.dialog');
  const titleId = useId();
  const pluginName = usePluginDisplayName(pluginId) ?? pluginId;
  const disablePlugin = usePluginStore((s) => s.disablePlugin);
  const heading = title || pluginName;
  const backRef = useRef<HTMLButtonElement>(null);
  const viewRef = useFocusTrap({
    isActive: true,
    restoreFocus: true,
    onEscape: onClose,
    initialFocus: () => backRef.current,
  });
  // Escape in the plugin's frame, which the page never sees as a key.
  useFrameEscape(viewRef, onClose);
  // The phone's back gesture and the browser's Back.
  useCloseOnBack({ onBack: onClose });
  // Opened from a menu: the focus goes back to the menu's button, after the trap's own restore.
  const [menuButton] = useState(() => {
    const el = returnTo;
    returnTo = null;
    return el;
  });
  useEffect(() => () => {
    if (!menuButton) return;
    requestAnimationFrame(() => { if (menuButton.isConnected) menuButton.focus({ preventScroll: true }); });
  }, [menuButton]);
  // A menu that closed as the view opened hands the focus back to its button,
  // behind the view: the view takes it back.
  useEffect(() => {
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        const view = viewRef.current;
        if (view && !view.contains(document.activeElement)) backRef.current?.focus({ preventScroll: true });
      });
    });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, [viewRef]);
  // Escape closes the view and nothing behind it (the reader, the composer),
  // unless a plugin dialog stands above it.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const view = viewRef.current;
      const target = e.target as Node | null;
      if (!view || (target && target !== document.body && !view.contains(target))) return;
      if (document.querySelector('[data-plugin-dialog-layer]')) return;
      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [viewRef]);

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      ref={viewRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-plugin-phone-view={pluginId}
      data-plugin-phone-view-slot={slot}
      className="fixed inset-0 flex flex-col bg-background text-foreground pt-[var(--app-top-inset)] outline-none"
      style={{ zIndex: PLUGIN_PHONE_VIEW_Z }}
    >
      <FocusGuardStart containerRef={viewRef} />
      <header className="flex h-14 shrink-0 items-center gap-1 border-b border-border ps-1 pe-1" data-plugin-phone-view-header=""
        // A plugin's dropdown list never covers the row that names it.
        {...{ [LIST_AVOID_ATTRIBUTE]: '' }}
      >
        <IconButton ref={backRef} size="icon-lg" label={t('back')} onClick={onClose}>
          <ArrowLeft />
        </IconButton>
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="truncate text-base font-semibold leading-tight">{heading}</h2>
          {/* Who draws below, in a place the plugin can't change. */}
          <p className="flex items-center gap-1 text-xs text-muted-foreground" data-plugin-phone-view-source="">
            <Puzzle className="h-3 w-3 flex-shrink-0" aria-hidden="true" />
            <span className="min-w-0 truncate">{tDialog('from_plugin', { name: pluginName })}</span>
          </p>
        </div>
        <PluginDialogMenu
          name={pluginName}
          size="touch"
          onTurnOff={() => {
            cancelForPlugin(pluginId);
            disablePlugin(pluginId);
            onClose();
          }}
        />
      </header>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-[env(safe-area-inset-bottom)]" data-plugin-slot={slot}>
        {children}
      </div>
      <FocusGuardEnd containerRef={viewRef} />
    </div>,
    document.body,
  );
}
