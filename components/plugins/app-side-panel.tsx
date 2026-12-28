'use client';

// The plugin side panel of Calendar, Contacts, Files and Settings (slot
// app-side-panel), built like the reader's (email-viewer.tsx): one button at
// the end of the view's h-14 toolbar row shows and hides it, it can be
// dragged between 200 and 500 px, and it lies over the view instead of
// squeezing it when the view would get too narrow. Its width and whether it
// is folded are kept in localStorage for all four views. Until the user
// folds or opens it, a plugin that asked to start folded starts folded.
// Only a plugin whose shouldShow says yes gets the button and the panel.
//
// Each view mounts its own panel, so the frame starts over when the user
// switches views; the plugin keeps what it needs in its storage. In the Pro
// shell's panes there is none (only a Mail pane's reader panel).
//
// Phones, and Settings below 1024 px (phone-shaped there), have no room for
// a panel: a button in the phone header (PhoneHeaderActions, and Contacts'
// row over an open contact) opens it over the whole screen instead, and so
// does api.ui.openPanel there. A plugin with an onAction hook is asked first
// (surface `app-side-panel`, actionId `open`, context { view, context }), as
// before: when it opens a dialog of its own, that is what shows; when it
// opens none, the host's full-screen view (plugin-phone-view.tsx) shows.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { formatShortcutCombo } from '@/lib/shortcut-keys';
import { choiceFormat, usePersistedState, widthFormat } from '@/hooks/use-persisted-state';
import { useTranslations } from 'next-intl';
import { Puzzle } from '@/components/icons';
import { lazyNamedIconComponent } from '@/components/icons/use-named-icon';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { ResizeHandle } from '@/components/layout/resize-handle';
import { PluginSlot } from '@/components/plugins/plugin-slot';
import { usePluginSlotOffers } from '@/hooks/use-plugin-slot-offers';
import { useIsEmbedded } from '@/hooks/use-is-embedded';
import { useIsMobile } from '@/hooks/use-media-query';
import { onPanelRequest } from '@/lib/plugin-sandbox/panel-requests';
import { sidePanelLooks, subscribeSidePanels } from '@/lib/plugin-sandbox/side-panels';
import { runPluginAction } from '@/lib/plugin-sandbox/actions';
import { get as getActivePlugin } from '@/lib/plugin-sandbox/registry';
import { hasDialogFor, subscribe as subscribeDialogs } from '@/lib/plugin-sandbox/host-dialog';
import { closePhoneView, openPhoneView } from '@/lib/plugin-sandbox/phone-views';
import { shortcutKeysFor } from '@/lib/plugin-sandbox/shortcuts';
import type { AppSidePanelContext, AppSidePanelViewName } from '@/lib/plugin-sandbox/assistant/f.types';
import { cn } from '@/lib/cn';
import { useFrameEscape } from './use-frame-escape';
import { useShownPluginIds } from './use-shown-offers';
import { displayNameById } from '@/lib/plugin-sandbox/plugin-display';
import { createListeners } from '@/lib/listeners';

const NO_OFFERS: readonly { pluginId: string; hasShouldShow: boolean }[] = [];

export const APP_SIDE_PANEL_SLOT = 'app-side-panel';
export const APP_SIDE_PANEL_MIN_WIDTH = 200;
export const APP_SIDE_PANEL_MAX_WIDTH = 500;
export const APP_SIDE_PANEL_DEFAULT_WIDTH = 280;
/** The view keeps at least this much room next to a docked panel; with less the panel lies over it. */
export const APP_SIDE_PANEL_MIN_CONTENT = 480;
export const APP_SIDE_PANEL_COLLAPSED_KEY = 'appSidePanelCollapsed';
export const APP_SIDE_PANEL_WIDTH_KEY = 'appSidePanelWidth';
/** The id of a plugin shortcut that opens and closes its panel; its keys go into the button's title. */
export const PANEL_SHORTCUT_ID = 'toggle-panel';

const clampWidth = (n: number) => Math.max(APP_SIDE_PANEL_MIN_WIDTH, Math.min(APP_SIDE_PANEL_MAX_WIDTH, n));

/** The icon the first of these plugins gave itself (api.ui.setSidePanel), else the one for plugins. */
function usePanelIcon(pluginIds: string[]) {
  const looks = useSyncExternalStore(subscribeSidePanels, sidePanelLooks, sidePanelLooks);
  const name = pluginIds.map((id) => looks.get(id)?.icon).find(Boolean);
  return useMemo(() => lazyNamedIconComponent(name, Puzzle), [name]);
}

/**
 * The button that shows and hides a plugin side panel, the same in the
 * reader and in every other view: at the end of the toolbar row above the
 * panel. It has the plugin's icon: the sign for a panel stands for the
 * window's own one (components/layout/side-panel-toggle.tsx). One name
 * ("Plugin panel"); aria-pressed says whether it is open.
 * `shortcut`: the keys of the plugin's own shortcut for its panel.
 */
export function PluginPanelToggle({ pluginIds, open, onClick, className, buttonRef, shortcut }: {
  pluginIds: string[];
  open: boolean;
  onClick: () => void;
  className?: string;
  buttonRef?: React.Ref<HTMLButtonElement>;
  shortcut?: string | null;
}) {
  const t = useTranslations('email_viewer');
  const label = t('plugin_panel');
  const Icon = usePanelIcon(pluginIds);
  return (
    <Button
      ref={buttonRef}
      variant="ghost"
      size="icon"
      onClick={onClick}
      className={cn('h-8 w-8 shrink-0 text-muted-foreground', open && 'bg-muted text-foreground', className)}
      title={shortcut ? `${label} (${formatShortcutCombo(shortcut)})` : label}
      aria-label={label}
      aria-pressed={open}
      aria-keyshortcuts={shortcut ?? undefined}
      data-plugin-panel-toggle=""
    >
      <Icon className="w-4 h-4" />
    </Button>
  );
}

/** The keys of the panel shortcut of the first of these plugins that has one ("Alt+A"), or null. */
export function panelShortcutOf(pluginIds: string[]): string | null {
  for (const id of pluginIds) {
    const keys = shortcutKeysFor(id, PANEL_SHORTCUT_ID);
    if (keys) return keys;
  }
  return null;
}

/** The panel's name for screen readers: its plugins' names, else "Plugin panel". */
export function panelLabelOf(pluginIds: string[], fallback: string): string {
  const names = pluginIds.map((id) => displayNameById(id)).filter((n): n is string => !!n);
  return names.length ? names.join(', ') : fallback;
}

// ─── Where the panel can't dock: the plugin's dialog ───────────────

export interface AppSidePanelDialogEntry {
  pluginId: string;
  view: AppSidePanelViewName;
  context: AppSidePanelContext;
}

let dialogEntry: AppSidePanelDialogEntry | null = null;
const dialogListeners = createListeners();

function setDialogEntry(entry: AppSidePanelDialogEntry | null) {
  dialogEntry = entry;
  dialogListeners.notify();
}

/** The view whose plugin panel opens as a dialog right now (a phone), or null. */
export function useAppSidePanelDialogEntry(): AppSidePanelDialogEntry | null {
  return useSyncExternalStore(dialogListeners.subscribe, () => dialogEntry, () => null);
}

/** How long the host waits for a plugin's own dialog before it shows its full-screen view. */
export const OWN_DIALOG_WAIT_MS = 3000;

/** Whether the plugin's background registered an onAction hook. */
async function handlesActions(pluginId: string): Promise<boolean> {
  const background = getActivePlugin(pluginId)?.background;
  if (!background?.initPromise) return false;
  try {
    const info = await background.initPromise;
    return Array.isArray(info?.hooks) && info.hooks.includes('onAction');
  } catch {
    return false;
  }
}

/**
 * The view's panel where it can't dock. A plugin with an onAction hook is
 * asked for its dialog with what the view shows (the context is cut to its
 * permissions on the way). When it opens none (it has no such hook, its
 * hook returns without one, or none came within OWN_DIALOG_WAIT_MS), the
 * panel opens over the whole screen.
 */
export async function openAppSidePanelDialog(entry: AppSidePanelDialogEntry, pluginId = entry.pluginId): Promise<void> {
  if (!(await handlesActions(pluginId))) {
    openPhoneView(APP_SIDE_PANEL_SLOT, pluginId);
    return;
  }
  await new Promise<void>((resolve) => {
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      unsubscribe();
      clearTimeout(timer);
      if (!hasDialogFor(pluginId)) openPhoneView(APP_SIDE_PANEL_SLOT, pluginId);
      resolve();
    };
    // Its dialog came: that is the panel here.
    const unsubscribe = subscribeDialogs(() => {
      if (!hasDialogFor(pluginId) || settled) return;
      settled = true;
      unsubscribe();
      clearTimeout(timer);
      resolve();
    });
    const timer = setTimeout(settle, OWN_DIALOG_WAIT_MS);
    runPluginAction(pluginId, APP_SIDE_PANEL_SLOT, 'open', { view: entry.view, context: entry.context }).then(settle, settle);
  });
}

/** The phone's button for the view's plugin panel, which opens as a dialog there. */
export function AppSidePanelPhoneButton({ className }: { className?: string } = {}) {
  const t = useTranslations('email_viewer');
  const entry = useAppSidePanelDialogEntry();
  const Icon = usePanelIcon(entry ? [entry.pluginId] : []);
  if (!entry) return null;
  return (
    <IconButton
      size="icon-lg"
      label={t('plugin_panel_show')}
      onClick={() => { void openAppSidePanelDialog(entry); }}
      className={className}
      data-app-side-panel-phone=""
    >
      <Icon />
    </IconButton>
  );
}

// ─── The panel ─────────────────────────────────────────────────────

export interface UseAppSidePanelOptions {
  view: AppSidePanelViewName;
  /** What the view shows; keep it memoised, a new object is sent to the plugin. */
  context: AppSidePanelContext;
  /** False where the view has no room for a panel at any width it is in now (Settings below 1024 px): the dialog then. */
  dock?: boolean;
  /**
   * Folded here for now without changing the stored choice (Files while its
   * details panel is open), so the other views keep the panel as the user left it.
   */
  hidden?: boolean;
  /** Called when the panel opens, so the view can fold a panel it shares the place with (Files' details). */
  onOpen?: () => void;
}

export interface AppSidePanel {
  /** A plugin shows the panel here (outside the Pro shell's panes). */
  offered: boolean;
  /** The panel docks in this view now (else it is a dialog, or nothing). */
  docks: boolean;
  /** Whether the docked panel is open. */
  open: boolean;
  /** Whether the user's choice is to have it open (also while `hidden` folds it here). */
  wantsOpen: boolean;
  /** The button for the end of the toolbar row, or null. */
  toggle: ReactNode;
  /** The resize handle and the panel, as the last children of the row it sits in; null while folded. */
  panel: ReactNode;
  /** Put on the row the panel sits in: its width decides docked or over the view. */
  rowRef: (el: HTMLElement | null) => void;
  /** Folds the panel and keeps it folded. */
  close: () => void;
}

const WIDTH_FORMAT = widthFormat(APP_SIDE_PANEL_MIN_WIDTH, APP_SIDE_PANEL_MAX_WIDTH);

export function useAppSidePanel({ view, context, dock = true, hidden = false, onOpen }: UseAppSidePanelOptions): AppSidePanel {
  const t = useTranslations('email_viewer');
  const isEmbedded = useIsEmbedded();
  const isMobile = useIsMobile();
  const offers = usePluginSlotOffers(APP_SIDE_PANEL_SLOT);
  const shownProps = useMemo(() => ({ view, context }), [view, context]);
  const shownIds = useShownPluginIds(isEmbedded ? NO_OFFERS : offers, APP_SIDE_PANEL_SLOT, shownProps);
  const offered = shownIds.length > 0 && !isEmbedded;
  const docks = offered && dock && !isMobile;
  const asDialog = offered && !docks;

  const [choice, setChoice] = usePersistedState<boolean | null>(APP_SIDE_PANEL_COLLAPSED_KEY, null, choiceFormat);
  const [width, setWidth] = usePersistedState(APP_SIDE_PANEL_WIDTH_KEY, APP_SIDE_PANEL_DEFAULT_WIDTH, WIDTH_FORMAT);
  const widthAtStart = useRef(width);
  const [forcedOpen, setForcedOpen] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const [rowEl, setRowEl] = useState<HTMLElement | null>(null);
  const [rowWidth, setRowWidth] = useState(0);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!docks || !rowEl || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => setRowWidth(Math.round(entries[0]?.contentRect.width ?? 0)));
    ro.observe(rowEl);
    return () => ro.disconnect();
  }, [docks, rowEl]);

  const collapsed = choice ?? offers.some((o) => o.startFolded && shownIds.includes(o.pluginId));
  const tooNarrow = rowWidth > 0 && rowWidth - width < APP_SIDE_PANEL_MIN_CONTENT;
  const folded = collapsed || hidden || (tooNarrow && !forcedOpen);
  const overlay = !folded && tooNarrow;
  // Docked, the panel grows only as far as the view keeps its room: a drag
  // or the arrow keys stop there instead of folding the panel away.
  const dockedMax = rowWidth > 0 ? Math.max(APP_SIDE_PANEL_MIN_WIDTH, rowWidth - APP_SIDE_PANEL_MIN_CONTENT) : APP_SIDE_PANEL_MAX_WIDTH;

  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  const state = useRef({ offered, docks, folded, tooNarrow, view, context, pluginId: shownIds[0] ?? null });
  state.current = { offered, docks, folded, tooNarrow, view, context, pluginId: shownIds[0] ?? null };

  const setOpen = useCallback((want: boolean) => {
    const now = state.current;
    if (want) {
      setChoice(false);
      if (now.tooNarrow) setForcedOpen(true);
      // Opening on request puts the focus in the panel (the plugin's input).
      setFocusRequest((n) => n + 1);
      onOpenRef.current?.();
    } else {
      // Focus in the panel goes back to the button, not to the page's start.
      const hadFocus = !!panelRef.current && panelRef.current.contains(document.activeElement);
      setChoice(true);
      setForcedOpen(false);
      if (hadFocus) requestAnimationFrame(() => toggleRef.current?.focus());
    }
  }, [setChoice]);

  const close = useCallback(() => {
    if (!state.current.folded) setOpen(false);
  }, [setOpen]);
  // Escape in a plugin's frame in the panel closes it, as the button does.
  useFrameEscape(panelRef, close);

  // api.ui.openPanel / closePanel / togglePanel for this slot.
  useEffect(() => onPanelRequest((request) => {
    if (request.slot !== APP_SIDE_PANEL_SLOT) return null;
    const now = state.current;
    if (!now.offered) return null;
    if (!now.docks) {
      // No room for a panel: the plugin that asked gets the open request
      // for its dialog, and the panel itself stays closed.
      if (request.mode === 'close') {
        closePhoneView(request.pluginId);
        return false;
      }
      void openAppSidePanelDialog({ pluginId: request.pluginId, view: now.view, context: now.context });
      return false;
    }
    const want = request.mode === 'open' ? true : request.mode === 'close' ? false : now.folded;
    setOpen(want);
    return want;
  }), [setOpen]);

  // The phone button, while this view's panel is a dialog.
  const firstPluginId = shownIds[0] ?? null;
  useEffect(() => {
    if (!asDialog || !firstPluginId) return;
    setDialogEntry({ pluginId: firstPluginId, view, context });
    return () => setDialogEntry(null);
  }, [asDialog, firstPluginId, view, context]);

  const toggle = docks ? (
    <PluginPanelToggle pluginIds={shownIds} open={!folded} onClick={() => setOpen(folded)} buttonRef={toggleRef} shortcut={panelShortcutOf(shownIds)} />
  ) : null;

  const panel = docks && !folded ? (
    <>
      {!overlay && (
        <ResizeHandle
          pane="sidePanel"
          value={width}
          min={APP_SIDE_PANEL_MIN_WIDTH}
          max={Math.min(APP_SIDE_PANEL_MAX_WIDTH, dockedMax)}
          onResizeStart={() => { widthAtStart.current = width; }}
          // The panel is at the end: dragging towards the view makes it wider.
          onResize={(delta) => setWidth(clampWidth(Math.min(dockedMax, widthAtStart.current - delta)))}
          onResizeEnd={() => { widthAtStart.current = width; }}
          onDoubleClick={() => setWidth(Math.min(dockedMax, APP_SIDE_PANEL_DEFAULT_WIDTH))}
        />
      )}
      <div
        ref={panelRef}
        role="complementary"
        aria-label={panelLabelOf(shownIds, t('plugin_panel'))}
        data-app-side-panel={overlay ? 'overlay' : 'docked'}
        data-app-side-panel-view={view}
        data-window-end-column=""
        className={cn(
          'flex flex-col h-full border-s border-border bg-background overflow-hidden shrink-0',
          overlay && 'absolute inset-y-0 end-0 z-30 shadow-xl',
        )}
        style={overlay
          ? { width: Math.min(width, Math.max(APP_SIDE_PANEL_MIN_WIDTH, rowWidth - 48)) }
          : { width, minWidth: width }}
      >
        <div className="flex-1 min-h-0 overflow-y-auto">
          <PluginSlot name="app-side-panel" extraProps={{ view, context, focusRequest }} />
        </div>
      </div>
    </>
  ) : null;

  return { offered, docks, open: docks && !folded, wantsOpen: docks && !collapsed, toggle, panel, rowRef: setRowEl, close };
}
