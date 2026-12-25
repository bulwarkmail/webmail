'use client';

// Sandboxed slot mount. One iframe per (plugin, slot) - created lazily after
// the background instance confirms `shouldShow(context)` (if defined). The
// iframe renders the plugin's slot component using the plugin's bundle in a
// null-origin context; its height is pushed back via postMessage and applied
// to a wrapper <div>.
//
// A frame may ask the host to draw a dropdown list for it (the UI kit's
// Combobox). The host draws it in its own document, so it keeps to the frame:
// it draws a frame's list only while the user is in that frame (the frame has
// the focus, see FrameFocus), and never while a menu, popover or dialog of the
// app is open that the frame is not inside (a question the host asks about the
// plugin, an app dialog, a plugin's prompt on top of its own dialog, the menu
// beside a banner that turns the plugin off); an open list closes when either
// stops being so. Only a frame that is drawn with a real size gets one; it
// stands in the part of the window the frame takes up, plus its own height; it
// never covers a row where the host names a plugin (a dialog's header, a
// banner's name chip) or a part of the app marked with LIST_AVOID_ATTRIBUTE
// (the reader's subject, sender, details and trust banners, the top bar), and
// isn't drawn where it can't keep clear of them with room for two options; in
// a plugin's dialog it stays below the frame's top; its first row names the
// plugin; it is drawn in the layer of the plugin
// dialog the frame is in. It closes on any click outside it, on scrolling, on
// resizing, and when the frame stops showing.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { shallow } from 'zustand/shallow';
import { createPortal, flushSync } from 'react-dom';
import { useLocale, useTranslations } from 'next-intl';
import type { SlotName } from '@/lib/plugin-types';
import { kitStringFor } from '@/lib/plugin-sandbox/ui-kit/kit-strings';
import { useOutsidePress } from '@/hooks/use-dismiss';
import { useQuietState } from '@/hooks/use-quiet-state';
import { get as getActivePlugin } from '@/lib/plugin-sandbox/registry';
import type { SandboxInstance, SlotCallbacks } from '@/lib/plugin-sandbox/host-bridge';
import { loadHostBridge } from '@/lib/plugin-sandbox/load-host-bridge';
import type { FloatingDropdownOption, FloatingDropdownRect } from '@/lib/plugin-sandbox/protocol';
import { slotPropsFor } from '@/lib/plugin-sandbox/permissions';
import { getsHostLayout, isFillableSlot, isInlineSlot, maxSlotHeight, slotPurposeKey } from '@/lib/plugin-sandbox/slot-layout';
import { LIST_AVOID_ATTRIBUTE, READER_BANNER_SLOTS } from '@/lib/plugin-sandbox/list-avoid';
import { snapshotHostTheme } from '@/lib/plugin-sandbox/host-theme';
import { rememberedSlotSize, rememberSlotSize, type RememberedSize } from '@/lib/plugin-sandbox/slot-heights';
import { keepKey, parkFrame, takeFrame } from '@/lib/plugin-sandbox/frame-keeper';
import { afterNextPaint, afterPaint, queueBackgroundStart, queueFrameStart, waitsForPaint } from '@/lib/plugin-sandbox/frame-start-queue';
import { answerForMessage, likelyShown, rememberAnswerForMessage, rememberShouldShow } from '@/lib/plugin-sandbox/should-show-memory';

/** The message a slot's props are about, if any. */
function messageIdOf(props: Record<string, unknown>): string | undefined {
  const id = (props.email as { id?: unknown } | null | undefined)?.id;
  return typeof id === 'string' ? id : undefined;
}

/**
 * The place a shouldShow answer is remembered for: the slot, and for a slot
 * drawn once per category (email-details-section) the category too, or the
 * categories' answers overwrite each other and the last no hides the row the
 * plugin said yes to.
 */
function answerPlaceOf(slot: string, props: Record<string, unknown>): string {
  return 'category' in props ? `${slot}#${String(props.category ?? '')}` : slot;
}
import { useThemeStore } from '@/stores/theme-store';
import { pluginDeviceType, useUIStore } from '@/stores/ui-store';
import { usePluginStore } from '@/stores/plugin-store';
import { usePolicyStore } from '@/stores/policy-store';
import { ContextMenu, ContextMenuHeader, ContextMenuItem } from '@/components/ui/context-menu';
import { useContextMenu } from '@/hooks/use-context-menu';
import { AlertCircle, Check, Power, Puzzle } from '@/components/icons';
import { TOUCH_HIT_AREA } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { PluginFloatingMenu, type FloatingMenuState } from './plugin-floating-menu';
import { displayName, displayNameById } from '@/lib/plugin-sandbox/plugin-display';
import { usePluginDisplayName } from '@/lib/plugin-sandbox/plugin-display';

interface Props {
  pluginId: string;
  slot: SlotName;
  extraProps?: Record<string, unknown>;
  /**
   * The frame fills its panel and scrolls inside, instead of growing with its
   * content. Only in a slot made for that (slot-layout.ts FILLABLE_SLOTS).
   */
  fill?: boolean;
  /** With `fill`: the height the frame keeps however little room its panel has. */
  minFillHeight?: number;
  /**
   * Told whether the frame is up: false when the plugin's shouldShow says no
   * or its frame fails to start, true once it has started. For a slot that
   * stands in for a part of Bulwark (calendar-task-view), so the caller can
   * draw its own part again.
   */
  onShownChange?: (shown: boolean) => void;
  /** Told the frame's height (as the host sizes it) whenever it changes. */
  onHeightChange?: (height: number) => void;
  /**
   * The frame is the content of a plugin's dialog: once it has started, it
   * takes the focus when this says so (plugin-dialog-host.tsx), so a field
   * the plugin focuses gets the typing that follows. Until then it is no
   * inert stop while it reports 0 px (it has to be focusable when it starts),
   * and it draws no focus ring of its own: the plugin's field draws its own.
   */
  takeFocus?: () => boolean;
  /**
   * What else decides the frame's size besides the slot and the layout's
   * device type (the page of an app-page slot). The host remembers the size
   * per slot and this, and keeps it for the frame until the frame has drawn.
   */
  heightKey?: string;
  /**
   * A page or panel slot whose host header shows the page's or panel's title
   * right above the frame (the phone's app header, a side panel's header):
   * the plugin gets it as the hostShowsTitle prop and its PageHeader leaves
   * the title out.
   */
  hostShowsTitle?: boolean;
  /** The plugin failed to start (registry ResolvedSlotOffer.failed): the slot draws the line saying so. */
  failedStart?: boolean;
}

interface FloatingDropdownState {
  id: string;
  rect: FloatingDropdownRect;
  options: FloatingDropdownOption[];
  multiple?: boolean;
  selectedValues: string[];
  singleValue?: string;
  highlightedIndex: number;
  ariaLabel?: string;
}

/**
 * The host's open layers: its dialogs, the app's own and the plugins' alike
 * (modal or a popover like the event details), and its menus (ContextMenu and
 * the menus the app draws itself). They are in the document while open; one
 * kept there while closed is inert or hidden.
 */
const OPEN_LAYER_SELECTOR = '[aria-modal="true"], [role="alertdialog"], [role="dialog"], [role="menu"]';
/**
 * The button of an open popup. It also stands for a picker whose list has no
 * menu or dialog role of its own (searchable-select.tsx, the composer's menus).
 */
const OPEN_POPUP_BUTTON_SELECTOR = '[aria-haspopup]:not([aria-haspopup="false"])[aria-expanded="true"]';

/** A layer kept in the page while closed: the phone's reader menu slides out and turns inert. */
function isOpenLayer(el: Element): boolean {
  if (el.closest('[inert], [hidden]')) return false;
  for (let n: Element | null = el; n; n = n.parentElement) {
    if (getComputedStyle(n).display === 'none') return false;
  }
  return true;
}

/**
 * Whether a dialog, popover or menu of the host is open that `el` is not
 * inside. A list drawn for a frame in `el` would then lie over it, and it may
 * be the host asking about this very plugin or the menu that turns it off.
 */
export function hostLayerOutside(el: Element | null): boolean {
  if (typeof document === 'undefined') return false;
  if (!el) return true;
  for (const layer of document.querySelectorAll(OPEN_LAYER_SELECTOR)) {
    if (!layer.contains(el) && isOpenLayer(layer)) return true;
  }
  // A frame inside a menu or a dialog is in the popup that the open button
  // stands for; any other open popup has its own layer above.
  if (!el.closest(OPEN_LAYER_SELECTOR)) {
    for (const button of document.querySelectorAll(OPEN_POPUP_BUTTON_SELECTOR)) {
      if (isOpenLayer(button)) return true;
    }
  }
  return false;
}

/** Whether the frame shows: drawn, with some of it in the window. */
function frameShows(el: Element): boolean {
  if (!isDrawn(el)) return false;
  const area = shownArea(el);
  return area.right > area.left && area.bottom > area.top;
}

interface FocusStay {
  /** The focus was seen coming into the frame from the app, in a focused window, while the frame showed and no menu or dialog of the app was open. */
  counted: boolean;
  /** The user closed the frame's list during this stay, with a click outside it. */
  dismissed: boolean;
}

/** How long a press in the list may take before the focus counts again. */
const PRESS_HOLD_MS = 1000;
/** After the press: time for the frame to put the focus back into its field. */
const PRESS_SETTLE_MS = 300;
/** How often the focus is read while it is in the frame (no event says it left). */
const FOCUS_POLL_MS = 200;

/**
 * Follows the focus for one frame, for the rule that the host draws a frame's
 * list only while the user is in that frame.
 *
 * The user is in the frame while it has the focus: `document.activeElement`
 * is its iframe and the window has the focus. A frame can take the focus by
 * script, so that alone isn't enough. A stay in the frame counts only when
 * the focus was seen coming into it from the app while the app's window had
 * the focus, the frame showed and no menu, popover or dialog of the app was
 * open outside it. A stay that starts otherwise (the window coming back to
 * the front with the frame focused, a frame that took the focus while it
 * showed nothing, or while the menu that turns it off was open) gets no list
 * until the focus has left the frame and come back. A list the user closed with a click outside it isn't
 * drawn again in the same stay.
 *
 * Browsers don't all tell the page when the focus moves into a frame of
 * another origin, and none when it leaves the window from inside one, so the
 * focus is read on the app's focus and input events, when the frame asks, and
 * every 200 ms while it is in the frame.
 */
class FrameFocus {
  private stay: FocusStay | null = null;
  private last: { inFrame: boolean; windowFocused: boolean };
  private holdUntil = 0;
  private poll: ReturnType<typeof setInterval> | null = null;
  private timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(
    private readonly frame: () => HTMLIFrameElement | null,
    private readonly onLeave: () => void,
    /** A menu, popover or dialog of the app is open that the frame is not inside. */
    private readonly covered: () => boolean,
  ) {
    this.last = { inFrame: false, windowFocused: typeof document !== 'undefined' && document.hasFocus() };
  }

  /** Reads where the focus is now; true while it is in the frame. */
  observe = (): boolean => {
    if (typeof document === 'undefined') return false;
    // A press in the list: the pick goes to the frame first, then the frame
    // puts the focus back into its field.
    if (Date.now() < this.holdUntil) return this.stay !== null;
    const frame = this.frame();
    const windowFocused = document.hasFocus();
    const inFrame = !!frame && windowFocused && document.activeElement === frame;
    if (inFrame) {
      if (!this.stay) {
        // Taking the focus closes an open menu of the app (it closes when
        // the window loses the focus): a stay that starts while one is open
        // doesn't count either.
        this.stay = {
          counted: !this.last.inFrame && this.last.windowFocused && frameShows(frame) && !this.covered(),
          dismissed: false,
        };
        this.poll ??= setInterval(this.observe, FOCUS_POLL_MS);
      }
    } else if (this.stay) {
      this.stay = null;
      this.stopPoll();
      this.onLeave();
    }
    this.last = { inFrame, windowFocused };
    return inFrame;
  };

  /** 'yes' when the frame may have a list now, 'away' when the focus isn't in it. */
  allows(): 'yes' | 'away' | 'no' {
    if (!this.observe()) return 'away';
    return this.stay?.counted && !this.stay.dismissed ? 'yes' : 'no';
  }

  /** The user closed the list: none again until the focus has left the frame and come back. */
  dismiss(): void {
    if (this.stay) this.stay.dismissed = true;
  }

  /** A press in the list starts. */
  hold = (): void => {
    this.holdUntil = Date.now() + PRESS_HOLD_MS;
    this.later(this.observe, PRESS_HOLD_MS + 20);
  };

  /** The press in the list ended (its click went to the frame). */
  release = (): void => {
    this.holdUntil = Date.now() + PRESS_SETTLE_MS;
    this.later(this.observe, PRESS_SETTLE_MS + 20);
  };

  later(fn: () => void, ms: number): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      fn();
    }, ms);
    this.timers.add(timer);
  }

  /** Listens to the app's focus and input; returns the cleanup. */
  start(): () => void {
    const now = this.observe;
    // The focus moves after the input event, as its default action.
    const soon = () => this.later(this.observe, 0);
    window.addEventListener('focus', now);
    window.addEventListener('blur', now);
    document.addEventListener('focusin', now, true);
    document.addEventListener('focusout', soon, true);
    document.addEventListener('pointerdown', soon, true);
    document.addEventListener('mousedown', soon, true);
    document.addEventListener('keydown', soon, true);
    return () => {
      window.removeEventListener('focus', now);
      window.removeEventListener('blur', now);
      document.removeEventListener('focusin', now, true);
      document.removeEventListener('focusout', soon, true);
      document.removeEventListener('pointerdown', soon, true);
      document.removeEventListener('mousedown', soon, true);
      document.removeEventListener('keydown', soon, true);
      this.stopPoll();
      for (const timer of this.timers) clearTimeout(timer);
      this.timers.clear();
    };
  }

  private stopPoll(): void {
    if (this.poll !== null) clearInterval(this.poll);
    this.poll = null;
  }
}

/**
 * Whether the page has a user activation now (`navigator.userActivation`): a
 * click or a key in the app, or in one of its frames, within the last few
 * seconds. Where the browser has no such API this says yes.
 *
 * A small extra, not the protection. It stops a frame that opens a list while
 * the user only reads. It does not cover the five seconds or so after any
 * click or key in the app (the click that opened the message, or the one that
 * closed the frame's last list): the page counts as touched then, and a frame
 * that takes the focus gets its list. What keeps the user's trust parts free
 * is that a list never covers what carries LIST_AVOID_ATTRIBUTE.
 */
function pageRecentlyTouched(): boolean {
  if (typeof navigator === 'undefined') return true;
  const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
  return !activation || activation.isActive;
}

/** The frame's message can come in before the app hears that the focus moved into it. */
const FOCUS_ARRIVAL_MS = 100;
/** How often an open list checks that its frame still shows. */
const FRAME_CHECK_MS = 250;

/**
 * A frame that first draws less than the height the host keeps for it (a
 * plugin that shows nothing, or a loading line, until its data is there)
 * keeps that height this long for the rest of its content, then takes its
 * own height.
 */
export const SETTLE_MS = 1500;
/** How long a frame's size has to stay the same before the host remembers it. */
const REMEMBER_AFTER_MS = 400;
/**
 * How long a plugin has to say whether its slot shows, counted from the
 * question. It may still be starting: as long as the loader waits for a
 * plugin to start (loader.ts), so a busy device with many plugins doesn't
 * show the line for healthy ones.
 */
export const SHOULD_SHOW_LIMIT_MS = 30_000;
/** How long a slot frame has to draw before the host says the plugin could not be shown (a frame that starts later still shows). */
export const FRAME_READY_LIMIT_MS = 30_000;

function PluginIframeSlotFrame({ pluginId, slot, extraProps, fill: fillAsked = false, minFillHeight, onShownChange, onHeightChange, takeFocus, heightKey, hostShowsTitle, failedStart }: Props) {
  const fill = fillAsked && isFillableSlot(slot);
  // The kind of place the frame is in: its size is remembered per kind.
  const deviceType = useUIStore(pluginDeviceType);
  const sizeKind = heightKey ? `${deviceType}:${heightKey}` : deviceType;
  // The frame's name for screen readers: the plugin and what the slot is
  // ("Parcels: Message banner"), in the user's language.
  const tFrames = useTranslations('plugin_frames');
  const installedName = usePluginDisplayName(pluginId);
  const pluginName = installedName || activeName(pluginId) || pluginId;
  const purpose = slotPurposeKey(slot);
  const frameTitle = purpose ? tFrames('frame_name', { name: pluginName, what: tFrames(purpose) }) : pluginName;
  const frameTitleRef = useRef(frameTitle);
  frameTitleRef.current = frameTitle;
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<SandboxInstance | null>(null);
  // Keeps the frame for later (frame-keeper.ts) when its place leaves the
  // page; set while a frame is up. Called before the place is taken out,
  // while the frame is still in the document.
  const parkRef = useRef<(() => void) | null>(null);
  const setWrapper = useCallback((el: HTMLDivElement | null) => {
    wrapperRef.current = el;
    if (!el) return;
    return () => {
      parkRef.current?.();
      wrapperRef.current = null;
    };
  }, []);
  const onShownChangeRef = useRef(onShownChange);
  useEffect(() => { onShownChangeRef.current = onShownChange; }, [onShownChange]);
  const onHeightChangeRef = useRef(onHeightChange);
  useEffect(() => { onHeightChangeRef.current = onHeightChange; }, [onHeightChange]);
  const takeFocusRef = useRef(takeFocus);
  useEffect(() => { takeFocusRef.current = takeFocus; }, [takeFocus]);
  // The size the frame reported, once it counts (see onResize below); null until then.
  const [size, setSize] = useState<RememberedSize | null>(null);
  const sizeRef = useRef<RememberedSize | null>(size);
  sizeRef.current = size;
  // The frame has drawn something: a stop for Tab (also while it keeps the reserved height).
  const [drawn, setDrawn] = useQuietState(false);
  const [floatingDropdown, setFloatingDropdown] = useState<FloatingDropdownState | null>(null);
  const openDropdownRef = useRef<string | null>(null);
  openDropdownRef.current = floatingDropdown?.id ?? null;
  const dropdownStateRef = useRef<FloatingDropdownState | null>(null);
  dropdownStateRef.current = floatingDropdown;
  // The kit's Menu, drawn by the host (plugin-floating-menu.tsx), and where it may go.
  const [floatingMenu, setFloatingMenu] = useState<FloatingMenuState | null>(null);
  const placeMenu = useMemo(() => (anchor: FloatingDropdownRect, rows: number, height: number) =>
    placeForFrame(wrapperRef.current, { rect: anchor, options: Array.from({ length: rows }, (_, i) => ({ value: String(i), label: '' })) }, Math.min(height, MENU_MAX_HEIGHT)), []);
  // Bumped when an open list has to move (what it must not cover moved).
  const [, setPlacementTick] = useState(0);
  // Whether the user is in the frame. When the focus leaves it, its list closes.
  const focusRef = useRef<FrameFocus | null>(null);
  focusRef.current ??= new FrameFocus(
    () => wrapperRef.current?.querySelector('iframe') ?? null,
    () => {
      const id = openDropdownRef.current;
      if (id === null) return;
      instanceRef.current?.sendFloatingDropdownEvent({ type: 'floating-dropdown-dismiss', id });
      setFloatingDropdown((prev) => (prev?.id === id ? null : prev));
    },
    () => hostLayerOutside(wrapperRef.current),
  );
  // A list asked for just before the app heard that the focus moved into the frame.
  const pendingOpenRef = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const pendingMenuRef = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const inline = isInlineSlot(slot);
  // null = pending, true/false = decided. A slot without shouldShow is
  // decided from the first render, so its frame can start (or a kept one be
  // taken back) in the same commit as the place around it.
  const [show, setShow] = useQuietState<boolean | null>(() => initialShow(pluginId, slot));
  // The slot could not be shown: its frame failed to start or to render
  // ('error'), or it didn't start or answer within its limit ('timeout'). The
  // host draws a line in its place; Retry starts it again (attempt).
  const [failure, setFailure] = useQuietState<'error' | 'timeout' | null>(null);
  const [attempt, setAttempt] = useState(0);
  // The plugin failed to start: read on every render, so the line comes as
  // soon as the registry says so (every host re-renders on that).
  const startFailed = !!failedStart || activeFailed(pluginId);

  // A caller that builds its props inline hands over a new object on every
  // render; each one used to cost a shouldShow round trip to the plugin and a
  // props-update for the frame. Keep the last object while its values are
  // the same ones, without render-phase setState so React can bail out cleanly.
  const stablePropsRef = useRef(extraProps);
  if (!shallow(stablePropsRef.current, extraProps)) {
    stablePropsRef.current = extraProps;
  }
  const currentProps = stablePropsRef.current;

  // What the plugin may see of the surface the slot sits on. Everything the
  // plugin receives (shouldShow context, mount props, updates) goes through
  // this, so a ui:* permission never hands over mail, events or contacts.
  // A page or a panel also gets the host's layout, which the host sets itself
  // (slot-layout.ts getsHostLayout).
  const props = useMemo(() => {
    const active = getActivePlugin(pluginId);
    const seen = active ? slotPropsFor(active.plugin, slot, currentProps ?? {}) : {};
    return getsHostLayout(slot) ? { ...seen, deviceType, hostShowsTitle: hostShowsTitle === true } : seen;
  }, [pluginId, slot, currentProps, deviceType, hostShowsTitle]);

  // Decide whether to mount based on the plugin's shouldShow (background-side),
  // asked again when the device the app is laid out for changes.
  useEffect(() => {
    const active = getActivePlugin(pluginId);
    if (!active) { setShow(false); return; }
    const offer = active.slotOffers.find((o) => o.name === slot);
    if (!offer) { setShow(false); return; }
    // The plugin failed to start: nothing to ask, the slot says so.
    if (active.failed) {
      setShow(false);
      setFailure('error');
      return;
    }
    if (!offer.hasShouldShow) { setShow(true); return; }
    let cancelled = false;
    // A plugin that doesn't answer (still starting after the limit, or hung)
    // gets the line saying it could not be shown; an answer that comes
    // later still counts.
    const limit = setTimeout(() => { if (!cancelled) setFailure('timeout'); }, SHOULD_SHOW_LIMIT_MS);
    const answered = () => {
      clearTimeout(limit);
      setFailure((f) => (f === 'timeout' ? null : f));
    };
    active.background
      .evaluateShouldShow(slot, { deviceType, ...props })
      .then((s) => {
        if (cancelled) return;
        answered();
        const place = answerPlaceOf(slot, props);
        rememberShouldShow(pluginId, active.bundleHash, place, sizeKindRef.current, s);
        rememberAnswerForMessage(pluginId, active.bundleHash, place, sizeKindRef.current, messageIdOf(props), s);
        setShow(s);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        clearTimeout(limit);
        if ((err as { code?: unknown } | null)?.code === 'should-show-timeout') setFailure('timeout');
        else setShow(false);
      });
    return () => { cancelled = true; clearTimeout(limit); };
  }, [pluginId, slot, props, deviceType, attempt, startFailed, setShow, setFailure]);

  // A message the plugin was asked about before on this page load: its
  // answer then holds from the first paint (with the body, no banner that
  // comes or goes after it), and the plugin is asked again behind it.
  const activeNow = getActivePlugin(pluginId);
  const knownForMessage = activeNow && !activeNow.failed && activeNow.slotOffers.some((o) => o.name === slot && o.hasShouldShow)
    ? answerForMessage(pluginId, activeNow.bundleHash, answerPlaceOf(slot, props), sizeKind, messageIdOf(props))
    : undefined;
  const decided = knownForMessage ?? show;

  useEffect(() => {
    if (decided === false) onShownChangeRef.current?.(false);
  }, [decided]);

  // A slot whose plugin said yes every time lately starts its frame while
  // the plugin is asked again: its place is kept and the frame hidden until
  // the answer (should-show-memory.ts). A no then takes the place away.
  const likely = useMemo(() => {
    if (decided !== null || fill) return false;
    const active = getActivePlugin(pluginId);
    return !!active && !active.failed && likelyShown(pluginId, active.bundleHash, answerPlaceOf(slot, props), sizeKind);
  }, [decided, fill, pluginId, slot, sizeKind, props]);
  const mountable = decided === true || likely;

  // The place the frame gets from the first paint until it has drawn: the
  // size it had the last time here, else the height the plugin declares for
  // its first run. Only once shouldShow said yes, and never for a frame that
  // fills its panel.
  const reserve = useMemo<RememberedSize>(() => {
    if (!mountable || fill) return { height: 0 };
    const active = getActivePlugin(pluginId);
    return rememberedSlotSize(pluginId, active?.bundleHash, slot, sizeKind)
      ?? { height: active?.slotOffers.find((o) => o.name === slot)?.placeholderHeight ?? 0 };
  }, [mountable, fill, pluginId, slot, sizeKind]);
  const reserveRef = useRef(reserve);
  reserveRef.current = reserve;
  const sizeKindRef = useRef(sizeKind);
  sizeKindRef.current = sizeKind;
  // A caller that sizes something by the frame (the top banners' share of the window) counts the reserved height.
  useEffect(() => {
    if (reserve.height > 0) onHeightChangeRef.current?.(Math.min(reserve.height, maxSlotHeight(slot)));
  }, [reserve, slot]);

  // The latest props, for a frame that starts after they changed.
  const propsRef = useRef(props);
  propsRef.current = props;
  // The props the frame has (a kept frame gets them as it is taken back).
  const sentPropsRef = useRef<Record<string, unknown> | null>(null);

  // Spawn / tear down the slot iframe. The bridge is the plugin runtime's,
  // loaded with the plugin itself (stores/plugin-store.ts), so this import
  // only picks it up.
  useEffect(() => {
    if (!mountable) return;
    const active = getActivePlugin(pluginId);
    const hostContainer = wrapperRef.current;
    if (!active || !hostContainer) return;
    const locale = (globalThis as unknown as { __APP_LOCALE__?: string }).__APP_LOCALE__ ?? 'en';
    let live = true;
    let inst: SandboxInstance | null = null;
    // The reserved height gives way to the frame's own size, without
    // animation: at once when the frame is as tall or taller. A frame that
    // first draws less keeps the reserved height for up to SETTLE_MS, for the
    // content that usually follows (its data); then it takes its own height
    // at once. So a remembered height never adds a jump: the frame moves once
    // at most, where it used to grow from 0.
    let counts = false;
    let latest: RememberedSize = { height: 0 };
    let emptyTimer: ReturnType<typeof setTimeout> | null = null;
    let rememberTimer: ReturnType<typeof setTimeout> | null = null;
    let readyTimer: ReturnType<typeof setTimeout> | null = null;
    // A slot that failed to render keeps the size it had before.
    let broken = false;
    const remember = () => {
      rememberTimer = null;
      if (broken) return;
      rememberSlotSize(pluginId, active.bundleHash, slot, sizeKindRef.current, latest);
    };
    const apply = (next: RememberedSize) => {
      // With the frame's own height in the same task, so the frame and the
      // page around it never show a frame between the two.
      if (!sizeRef.current || sizeRef.current.height !== next.height || sizeRef.current.width !== next.width) {
        sizeRef.current = next;
        flushSync(() => setSize(next));
      }
      onHeightChangeRef.current?.(Math.min(next.height, maxSlotHeight(slot)));
      if (fill) return;
      if (rememberTimer) clearTimeout(rememberTimer);
      rememberTimer = setTimeout(remember, REMEMBER_AFTER_MS);
    };
    const callbacks: SlotCallbacks = {
      onSlotError: () => {
        if (!live) return;
        broken = true;
        setFailure('error');
        onShownChangeRef.current?.(false);
      },
      onResize: (h, w) => {
        if (!live) return;
        // Hidden by the page around it (a toolbar that put it into More):
        // the frame lays out at no width and reports sizes that mean
        // nothing. Measured at those, the toolbar found room again and
        // showed it, and hid it again.
        if (hiddenByAncestor(wrapperRef.current)) return;
        // Where the focus is, before the frame takes its new size: a frame
        // that took the focus while it showed nothing doesn't count as shown.
        focusRef.current?.observe();
        latest = w !== undefined ? { height: h, width: w } : { height: h };
        setDrawn(h > 0);
        if (!counts) {
          if (h < reserveRef.current.height) {
            emptyTimer ??= setTimeout(() => {
              emptyTimer = null;
              if (!live || counts) return;
              counts = true;
              apply(latest);
            }, SETTLE_MS);
            return;
          }
          counts = true;
          if (emptyTimer) clearTimeout(emptyTimer);
          emptyTimer = null;
        }
        apply(latest);
      },
      onFloatingDropdown: (msg) => {
        // A kit Menu: drawn on the same terms as a list, while the user is in the frame.
        if (msg.type === 'floating-menu-close') {
          if (pendingMenuRef.current?.id === msg.id) {
            clearTimeout(pendingMenuRef.current.timer);
            pendingMenuRef.current = null;
          }
          setFloatingMenu((prev) => (prev?.id === msg.id ? null : prev));
        } else if (msg.type === 'floating-menu-open') {
          if (pendingMenuRef.current) clearTimeout(pendingMenuRef.current.timer);
          pendingMenuRef.current = null;
          const refuse = () => instanceRef.current?.sendFloatingDropdownEvent({ type: 'floating-menu-dismiss', id: msg.id });
          const decide = (late: boolean) => {
            pendingMenuRef.current = null;
            if (!live) return;
            if ((!late && !pageRecentlyTouched()) || hostLayerOutside(hostContainer)) return refuse();
            const focus = focusRef.current?.allows() ?? 'no';
            if (focus === 'away' && !late) {
              pendingMenuRef.current = { id: msg.id, timer: setTimeout(() => decide(true), FOCUS_ARRIVAL_MS) };
              return;
            }
            if (focus !== 'yes') return refuse();
            setFloatingMenu({ id: msg.id, rect: msg.rect, align: msg.align, label: msg.label, items: msg.items });
          };
          decide(false);
        } else if (msg.type === 'floating-dropdown-open') {
          if (pendingOpenRef.current) clearTimeout(pendingOpenRef.current.timer);
          pendingOpenRef.current = null;
          // Refused: the frame hears that its list closed.
          const refuse = () => {
            instanceRef.current?.sendFloatingDropdownEvent({ type: 'floating-dropdown-dismiss', id: msg.id });
            setFloatingDropdown(null);
          };
          const decide = (late: boolean) => {
            pendingOpenRef.current = null;
            if (!live) return;
            // Nobody has touched the page for a few seconds: no list.
            if (!late && !pageRecentlyTouched()) return refuse();
            // Not over a dialog, popover or menu the frame is not inside.
            if (hostLayerOutside(hostContainer)) return refuse();
            // Only while the user is in the frame.
            const focus = focusRef.current?.allows() ?? 'no';
            if (focus === 'away' && !late) {
              pendingOpenRef.current = { id: msg.id, timer: setTimeout(() => decide(true), FOCUS_ARRIVAL_MS) };
              return;
            }
            if (focus !== 'yes') return refuse();
            // No place that keeps clear of what the list must not cover.
            if (!placeForFrame(hostContainer, msg)) return refuse();
            setFloatingDropdown({
              id: msg.id,
              rect: msg.rect,
              options: msg.options,
              multiple: msg.multiple,
              selectedValues: msg.selectedValues,
              singleValue: msg.singleValue,
              highlightedIndex: msg.highlightedIndex,
              ariaLabel: msg.ariaLabel,
            });
          };
          decide(false);
        } else if (msg.type === 'floating-dropdown-update') {
          setFloatingDropdown((prev) => {
            if (!prev || prev.id !== msg.id) return prev;
            return {
              ...prev,
              ...(msg.rect ? { rect: msg.rect } : {}),
              ...(msg.options ? { options: msg.options } : {}),
              ...(msg.multiple !== undefined ? { multiple: msg.multiple } : {}),
              ...(msg.selectedValues ? { selectedValues: msg.selectedValues } : {}),
              ...(msg.singleValue !== undefined ? { singleValue: msg.singleValue } : {}),
              ...(msg.highlightedIndex !== undefined ? { highlightedIndex: msg.highlightedIndex } : {}),
            };
          });
        } else if (msg.type === 'floating-dropdown-close') {
          if (pendingOpenRef.current?.id === msg.id) {
            clearTimeout(pendingOpenRef.current.timer);
            pendingOpenRef.current = null;
          }
          setFloatingDropdown((prev) => (prev?.id === msg.id ? null : prev));
        }
      },
    };
    // Once up, the frame is kept for later when its place leaves the page
    // (frame-keeper.ts): not a dialog's frame, nor one that failed.
    const key = keepKey(pluginId, active.bundleHash, active.tier, slot, fill);
    let up = false;
    let parked = false;
    parkRef.current = () => {
      if (!live || !up || broken || !inst || takeFocusRef.current) return;
      parked = parkFrame(key, inst);
    };
    // Up from here: the frame's name, its size, its focus and whether it shows.
    const started = (created: SandboxInstance, shown: Promise<unknown>) => {
      inst = created;
      instanceRef.current = created;
      if (created.iframe) created.iframe.title = frameTitleRef.current;
      // A dialog's frame takes the focus once it has started (it is visible
      // from init-done on), from here: the app's document may always move
      // the focus into a frame, while a browser may refuse a frame that asks
      // for it with no user action of its own in it (Chromium does), and the
      // typing after the key that opened the dialog goes nowhere. With the
      // focus in the frame, the plugin's own focus() of a field works.
      if (takeFocusRef.current) {
        const frame = hostContainer.querySelector('iframe');
        if (frame) frame.style.outline = 'none';
        created.initPromise.then(() => {
          if (!live || !frame || !frame.isConnected || !takeFocusRef.current?.()) return;
          if (frame.ownerDocument.activeElement !== frame) frame.focus({ preventScroll: true });
        }, () => {});
      }
      // A frame that fails to start, or doesn't within its limit, gets the
      // line in its place; one that starts late still shows. A caller that can
      // draw something in its place hears it too.
      readyTimer = setTimeout(() => {
        if (!live) return;
        setFailure((f) => f ?? 'timeout');
        onShownChangeRef.current?.(false);
      }, FRAME_READY_LIMIT_MS);
      void Promise.resolve(shown).then(
        () => {
          if (!live) return;
          up = true;
          if (readyTimer) clearTimeout(readyTimer);
          setFailure((f) => (f === 'timeout' ? null : f));
          onShownChangeRef.current?.(true);
        },
        () => {
          if (!live) return;
          if (readyTimer) clearTimeout(readyTimer);
          setFailure('error');
          onShownChangeRef.current?.(false);
        },
      );
    };
    // A frame of this plugin and slot kept from before: shown again with the
    // props of this place, at once. Else a new one.
    const kept = takeFocusRef.current ? null : takeFrame(key, hostContainer);
    let cancelStart: (() => void) | null = null;
    const aroundContent = waitsForPaint(slot);
    if (kept) {
      // Ready already: kept again if its place goes before it has drawn. Its
      // place is held from now; it draws the new props once the page around
      // it has painted (the message's body first).
      up = true;
      let drawn!: (value: unknown) => void;
      let failed!: (err: unknown) => void;
      const shown = new Promise((resolve, reject) => { drawn = resolve; failed = reject; });
      // The props go with the reuse (the latest then), not as an update before it.
      sentPropsRef.current = propsRef.current;
      const reuse = () => {
        if (!live) return;
        sentPropsRef.current = propsRef.current;
        kept.reuse(propsRef.current, callbacks).then(drawn, failed);
      };
      // The props go once the body has painted: on a desktop right after
      // that paint (the frame draws a frame later; sent before it, the
      // frame's render held the body by some 40 ms), on phones and tablets,
      // where a frame's render held the body by seconds, at the next idle
      // moment. A frame the user opened takes them at once.
      if (aroundContent && !takeFocusRef.current) cancelStart = deviceType === 'desktop' ? afterNextPaint(reuse) : afterPaint(reuse);
      else reuse();
      started(kept, shown);
    } else {
      const start = () => loadHostBridge().then(({ createSlotInstance }) => {
        if (!live) return;
        const created = createSlotInstance({
          plugin: active.plugin,
          slot,
          code: active.code,
          codeSignatures: active.codeSignatures,
          locale,
          tier: active.tier,
          extraProps: props,
          fill,
          hostContainer,
          ...callbacks,
        });
        if (propsRef.current !== props) created.updateProps(propsRef.current);
        sentPropsRef.current = propsRef.current;
        started(created, created.initPromise);
        return created.initPromise;
      });
      // A frame the user opened (a dialog, a panel, a page) starts at once.
      // Others wait until the page around them has painted, and start in
      // page order, a few at a time (frame-start-queue.ts).
      // A slot that drew nothing the last time here (a banner that only
      // shows for some messages) starts last, after the others.
      const drewNothing = !fill && rememberedSlotSize(pluginId, active.bundleHash, slot, sizeKindRef.current)?.height === 0;
      // A part on every page (a sidebar section) waits too: the mail list
      // comes first.
      // A start that fails shows its line through `started`; nothing more to do here.
      if (takeFocusRef.current || fill) start().catch(() => {});
      else cancelStart = drewNothing ? queueBackgroundStart(start) : queueFrameStart(hostContainer, start);
    }
    return () => {
      cancelStart?.();
      parkRef.current = null;
      live = false;
      if (readyTimer) clearTimeout(readyTimer);
      if (emptyTimer) clearTimeout(emptyTimer);
      if (rememberTimer) {
        clearTimeout(rememberTimer);
        remember();
      }
      sizeRef.current = null;
      setSize((prev) => (prev === null ? prev : null));
      setDrawn(false);
      if (pendingOpenRef.current) clearTimeout(pendingOpenRef.current.timer);
      pendingOpenRef.current = null;
      if (pendingMenuRef.current) clearTimeout(pendingMenuRef.current.timer);
      pendingMenuRef.current = null;
      // Kept in the lot, the frame lives on; else it goes.
      if (!parked) {
        try { inst?.destroy(); } catch { /* ignore */ }
      }
      instanceRef.current = null;
      setFloatingDropdown(null);
      setFloatingMenu(null);
    };
    // We intentionally don't depend on props here - propagating prop
    // changes happens via postMessage below to avoid iframe churn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mountable, pluginId, slot, fill, attempt]);

  // The name follows the language and the plugin's name.
  useEffect(() => {
    const frame = wrapperRef.current?.querySelector('iframe');
    if (frame) frame.title = frameTitle;
  }, [frameTitle]);

  // Push prop updates without remount.
  useEffect(() => {
    if (!instanceRef.current || sentPropsRef.current === props) return;
    sentPropsRef.current = props;
    instanceRef.current.updateProps(props);
  }, [props]);

  // Follow the focus while the frame is up.
  useEffect(() => {
    if (decided !== true) return;
    return focusRef.current?.start();
  }, [decided]);

  // An open list closes when a dialog, popover or menu opens that the frame
  // is not inside, or when the frame stops showing: taken out of the page,
  // hidden by a style or class change, or left with no room by the layout.
  // When a part it must not cover appears or moves, it moves, or closes when
  // no place is left.
  const openDropdownId = floatingDropdown?.id ?? null;
  useEffect(() => {
    if (openDropdownId === null || typeof MutationObserver === 'undefined') return;
    let drawnAt = '';
    const closeIfGone = () => {
      focusRef.current?.observe();
      const frame = wrapperRef.current?.querySelector('iframe') ?? wrapperRef.current;
      const dropdown = dropdownStateRef.current;
      const place = frame && frameShows(frame) && !hostLayerOutside(wrapperRef.current) && dropdown?.id === openDropdownId
        ? placeForFrame(wrapperRef.current, dropdown)
        : null;
      if (place) {
        const at = JSON.stringify(place);
        if (drawnAt && at !== drawnAt) setPlacementTick((n) => n + 1);
        drawnAt = at;
        return;
      }
      instanceRef.current?.sendFloatingDropdownEvent({ type: 'floating-dropdown-dismiss', id: openDropdownId });
      setFloatingDropdown((prev) => (prev?.id === openDropdownId ? null : prev));
    };
    const observer = new MutationObserver(closeIfGone);
    observer.observe(document.body, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ['aria-modal', 'role', 'aria-expanded', 'aria-haspopup', 'inert', 'hidden', 'style', 'class', LIST_AVOID_ATTRIBUTE],
    });
    // The layout can take the frame's room with no change in those attributes.
    const timer = setInterval(closeIfGone, FRAME_CHECK_MS);
    closeIfGone();
    return () => {
      observer.disconnect();
      clearInterval(timer);
    };
  }, [openDropdownId]);

  // Re-theme the live slot iframe when the host theme changes (dark/light
  // toggle or custom theme switch), without tearing down the iframe. Reacting
  // to resolvedTheme + activeThemeId covers both; the snapshot reads the
  // resolved DOM values so it picks up whichever is active.
  const resolvedTheme = useThemeStore((s) => s.resolvedTheme);
  const activeThemeId = useThemeStore((s) => s.activeThemeId);
  useEffect(() => {
    instanceRef.current?.setTheme(snapshotHostTheme());
    // The store may apply the new theme to the page after this render: read
    // it again a frame later, so the frame never keeps the old values.
    const frame = requestAnimationFrame(() => instanceRef.current?.setTheme(snapshotHostTheme()));
    return () => cancelAnimationFrame(frame);
  }, [resolvedTheme, activeThemeId]);

  const failureLine = failure && (
    <PluginSlotFailure
      pluginId={pluginId}
      slot={slot}
      roomy={fill || slot === 'app-page'}
      onRetry={() => {
        setFailure(null);
        setAttempt((n) => n + 1);
      }}
    />
  );
  if (!mountable) return failureLine || null;
  // The frame's own size once it counts, the reserved one until then; none
  // while the line says it could not be shown (a frame that starts late
  // still takes its place).
  const height = failure ? 0 : size?.height ?? reserve.height;
  const width = failure ? 0 : size ? size.width : reserve.width;
  // Started before the plugin said yes: nothing of it shows until it does.
  const unconfirmed = decided !== true ? { visibility: 'hidden' as const } : null;
  const wrapper = (
    <div
      ref={setWrapper}
      style={inline
        ? { display: 'inline-block', verticalAlign: 'middle', height, width: width ?? 0, maxWidth: '100%', overflow: 'hidden', ...unconfirmed }
        // Never taller than the slot's limit, whatever the frame says.
        : fill && !failure ? { flex: '1 1 0%', minHeight: minFillHeight ?? 0 } : { height, minHeight: height, maxHeight: maxSlotHeight(slot), overflow: 'hidden', ...unconfirmed }}
      // A frame with nothing to show must not be a stop for Tab, where the
      // focus would vanish. Not visibility: hidden, because the browser stops
      // rendering an isolated frame then, and only its rendering reports a height.
      // A dialog's frame is the dialog's content, and takes the focus as it starts.
      inert={(!fill && !drawn && !takeFocus) || !!failure || decided !== true}
      data-plugin-iframe-slot={`${pluginId}:${slot}`}
      data-plugin-iframe-fill={fill || undefined}
      // Another plugin's list never lies over a banner in the reader.
      {...(READER_BANNER_SLOTS.has(slot) ? { [LIST_AVOID_ATTRIBUTE]: '' } : {})}
    />
  );
  return (
    <>
      {slot === 'app-top-banner' ? (
        // The top banner is on every page and looks like part of the app:
        // the host names its plugin beside it, with the way to turn it off,
        // also while the frame shows nothing. At the window's top it is the
        // row the window's controls lie over, so it makes room for them.
        <div className="flex items-start" data-plugin-top-banner={pluginId} data-window-top-row="">
          <div className="min-w-0 flex-1">{failureLine}{wrapper}</div>
          <TopBannerControl pluginId={pluginId} />
        </div>
      ) : <>{failureLine}{wrapper}</>}
      {floatingDropdown && (
        <FloatingDropdownPortal
          dropdown={floatingDropdown}
          pluginName={displayNameById(pluginId) || pluginId}
          wrapperEl={wrapperRef.current}
          onSelect={(option) => {
            instanceRef.current?.sendFloatingDropdownEvent({
              type: 'floating-dropdown-select',
              id: floatingDropdown.id,
              option,
            });
          }}
          onHighlight={(index) => {
            instanceRef.current?.sendFloatingDropdownEvent({
              type: 'floating-dropdown-highlight',
              id: floatingDropdown.id,
              index,
            });
          }}
          onDismiss={(reason) => {
            // Closed by the user with a click outside: not drawn again until
            // they have left the frame and come back.
            if (reason === 'outside') focusRef.current?.dismiss();
            instanceRef.current?.sendFloatingDropdownEvent({
              type: 'floating-dropdown-dismiss',
              id: floatingDropdown.id,
            });
            setFloatingDropdown(null);
          }}
          onPressStart={focusRef.current.hold}
          onPressEnd={focusRef.current.release}
        />
      )}
      {floatingMenu && (
        <PluginFloatingMenu
          menu={floatingMenu}
          pluginName={displayNameById(pluginId) || pluginId}
          layer={wrapperRef.current?.closest<HTMLElement>('[data-plugin-dialog-layer]') ?? document.body}
          place={placeMenu}
          onSelect={(itemId) => closeMenu({ type: 'floating-menu-select', id: floatingMenu.id, itemId }, true)}
          onDismiss={(refocus) => closeMenu({ type: 'floating-menu-dismiss', id: floatingMenu.id }, refocus)}
        />
      )}
    </>
  );

  /** Tell the frame, take the menu down, and give the focus back to the frame after a pick or a key. */
  function closeMenu(msg: { type: 'floating-menu-select'; id: string; itemId: string } | { type: 'floating-menu-dismiss'; id: string }, refocus: boolean) {
    instanceRef.current?.sendFloatingDropdownEvent(msg);
    setFloatingMenu(null);
    // Once the menu is gone, so the frame's next stay counts (FrameFocus).
    if (refocus) requestAnimationFrame(() => wrapperRef.current?.querySelector('iframe')?.focus({ preventScroll: true }));
  }
}

function areSlotPropsEqual(prev: Props, next: Props): boolean {
  return (
    !activeFailed(next.pluginId)
    && prev.pluginId === next.pluginId
    && prev.slot === next.slot
    && prev.fill === next.fill
    && prev.minFillHeight === next.minFillHeight
    && prev.onShownChange === next.onShownChange
    && prev.onHeightChange === next.onHeightChange
    && prev.takeFocus === next.takeFocus
    && prev.heightKey === next.heightKey
    && prev.hostShowsTitle === next.hostShowsTitle
    && prev.failedStart === next.failedStart
    && shallow(prev.extraProps, next.extraProps)
  );
}

/**
 * A plugin's slot. When the slot can't be shown (the plugin's component
 * throws, its frame doesn't start, the host's own part of it breaks) the host
 * draws one quiet line in its place with a Retry; the rest of the page, the
 * plugin's other slots and other plugins' slots go on as they are.
 */
export const PluginIframeSlot = React.memo(function PluginIframeSlot(props: Props) {
  return (
    <SlotBoundary pluginId={props.pluginId} slot={props.slot} roomy={!!props.fill || props.slot === 'app-page'}>
      <PluginIframeSlotFrame {...props} />
    </SlotBoundary>
  );
}, areSlotPropsEqual);

class SlotBoundary extends React.Component<{ pluginId: string; slot: SlotName; roomy: boolean; children: React.ReactNode }, { failed: boolean; attempt: number }> {
  state = { failed: false, attempt: 0 };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error(`[plugin-sandbox] "${this.props.pluginId}" slot "${this.props.slot}" broke in the page:`, error);
  }

  render() {
    if (this.state.failed) {
      return (
        <PluginSlotFailure
          pluginId={this.props.pluginId}
          slot={this.props.slot}
          roomy={this.props.roomy}
          onRetry={() => this.setState((s) => ({ failed: false, attempt: s.attempt + 1 }))}
        />
      );
    }
    return <React.Fragment key={this.state.attempt}>{this.props.children}</React.Fragment>;
  }
}

/**
 * "<Plugin> could not be shown" with a Retry, in the slot's place, in muted
 * text. A slot in a toolbar row gets only a dimmed icon that says it in its
 * title; a panel or a page gets the line at its top, a little larger.
 */
export function PluginSlotFailure({ pluginId, slot, roomy, onRetry }: { pluginId: string; slot: SlotName; roomy: boolean; onRetry: () => void }) {
  const t = useTranslations('plugin_frames');
  const installedName = usePluginDisplayName(pluginId);
  const name = installedName || activeName(pluginId) || pluginId;
  const text = t('could_not_show', { name });
  if (isInlineSlot(slot)) {
    return (
      <span
        role="img"
        aria-label={text}
        aria-disabled="true"
        title={text}
        data-plugin-slot-failure={`${pluginId}:${slot}`}
        className="inline-flex h-8 w-8 flex-shrink-0 items-center justify-center text-muted-foreground opacity-60"
      >
        <AlertCircle className="h-4 w-4" aria-hidden="true" />
      </span>
    );
  }
  return (
    <div
      role="status"
      data-plugin-slot-failure={`${pluginId}:${slot}`}
      className={cn('flex min-w-0 items-center gap-2 text-muted-foreground', roomy ? 'px-4 py-3 text-sm' : 'px-3 py-1.5 text-xs')}
    >
      <AlertCircle className={cn('flex-shrink-0', roomy ? 'h-4 w-4' : 'h-3.5 w-3.5')} aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate" title={text}>{text}</span>
      <button
        type="button"
        onClick={onRetry}
        className={cn(TOUCH_HIT_AREA, 'flex-shrink-0 rounded-sm font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring')}
      >
        {t('retry')}
      </button>
    </div>
  );
}

/** Whether an ancestor of the slot's place is taken out of the layout with an inline display: none. */
function hiddenByAncestor(el: HTMLElement | null): boolean {
  for (let n = el?.parentElement ?? null; n; n = n.parentElement) {
    if (n.style.display === 'none') return true;
  }
  return false;
}

/** Whether a slot shows, when that is known before asking the plugin: no offer, a failed plugin, or no shouldShow. */
function initialShow(pluginId: string, slot: SlotName): boolean | null {
  try {
    const active = getActivePlugin(pluginId);
    if (!active || active.failed) return false;
    const offer = active.slotOffers.find((o) => o.name === slot);
    if (!offer) return false;
    return offer.hasShouldShow ? null : true;
  } catch {
    return null;
  }
}

/** The running plugin's name; none when the registry can't say (this line is drawn when things broke). */
function activeName(pluginId: string): string | undefined {
  try {
    return displayNameById(pluginId);
  } catch {
    return undefined;
  }
}

function activeFailed(pluginId: string): boolean {
  try {
    return !!getActivePlugin(pluginId)?.failed;
  } catch {
    return false;
  }
}

/**
 * Beside a plugin's top banner: the plugin's name, which its frame can't
 * cover or change, and a menu to turn the plugin off, headed by the name
 * (below 640 px the chip shows only its icon, so the menu says whose it is).
 * A plugin the administrator turned on for everyone can't be turned off
 * here, so it gets the name only, shown at every width.
 */
function TopBannerControl({ pluginId }: { pluginId: string }) {
  const t = useTranslations('plugins.dialog');
  const installed = usePluginStore((s) => s.plugins.find((p) => p.id === pluginId));
  const forcedByPolicy = usePolicyStore((s) => s.isPluginForceEnabled(pluginId));
  const disablePlugin = usePluginStore((s) => s.disablePlugin);
  const menu = useContextMenu<null>();
  const open = menu.contextMenu.isOpen;
  const name = (installed && displayName(installed)) || displayNameById(pluginId) || pluginId;
  const forced = installed?.forceEnabled === true || forcedByPolicy;
  const chipClass = 'inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground';
  // On a phone the banner keeps the width: the chip is the plugin mark alone,
  // with the 44 px hit area of a touch screen, and names the plugin in its
  // menu, also for a plugin the administrator keeps on.
  const phone = useUIStore(pluginDeviceType) === 'mobile';

  if (forced && !phone) {
    return (
      <span role="note" className={cn(chipClass, 'm-1 flex-shrink-0')} title={t('from_plugin', { name })} aria-label={t('from_plugin', { name })} data-plugin-banner-source="">
        <Puzzle className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
        <span className="max-w-[6rem] truncate sm:max-w-[10rem]">{name}</span>
      </span>
    );
  }
  const chip = (
    <>
      <Puzzle className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
      {!phone && <span className="hidden max-w-[10rem] truncate sm:inline">{name}</span>}
    </>
  );
  return (
    <div className="relative m-1 flex-shrink-0" data-plugin-banner-source="">
      <button
        type="button"
        onClick={(e) => (open ? menu.closeContextMenu() : menu.openContextMenuFrom(e.currentTarget, null, 'end'))}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={forced ? t('from_plugin', { name }) : t('plugin_menu', { name })}
        title={t('from_plugin', { name })}
        className={cn(chipClass, phone && TOUCH_HIT_AREA, 'transition-colors duration-150 hover:bg-muted hover:text-foreground', open && 'bg-muted text-foreground')}
        data-plugin-banner-chip={phone ? 'icon' : 'name'}
      >
        {chip}
      </button>
      <ContextMenu ref={menu.menuRef} isOpen={open} position={menu.contextMenu.position} onClose={menu.closeContextMenu} label={t('plugin_menu', { name })}>
        <ContextMenuHeader>{t('from_plugin', { name })}</ContextMenuHeader>
        {!forced && (
          <ContextMenuItem
            icon={Power}
            label={t('turn_off', { name })}
            destructive
            onClick={() => { menu.closeContextMenu(); disablePlugin(pluginId); }}
          />
        )}
      </ContextMenu>
    </div>
  );
}

export interface Box { left: number; top: number; right: number; bottom: number }

export interface DropdownPlacement {
  left: number;
  width: number;
  /** One of top and bottom is set: the list opens downward from top or upward from bottom. */
  top?: number;
  bottom?: number;
  maxHeight: number;
}

export const DROPDOWN_MAX_HEIGHT = 240;
/** A kit Menu is as tall as its rows, up to this; past it, it scrolls. */
const MENU_MAX_HEIGHT = 480;
/** Room for the row naming the plugin and one option; with less the list doesn't open. */
export const DROPDOWN_MIN_HEIGHT = 64;
/** The list's border, padding and the row naming the plugin. */
const DROPDOWN_CHROME = 36;
/** One option row. */
const DROPDOWN_ROW = 32;
/** Between the anchor and the list. */
const DROPDOWN_GAP = 4;
/** Kept free between the list and the window's edge. */
const DROPDOWN_EDGE = 8;

/**
 * The height a frame's list needs at least: the row naming the plugin and two
 * options (one for a list of one). With less room it isn't drawn.
 */
export function minListHeight(options: number): number {
  return DROPDOWN_CHROME + Math.min(2, Math.max(1, options)) * DROPDOWN_ROW;
}

export { LIST_AVOID_ATTRIBUTE, READER_BANNER_SLOTS };

/**
 * What the list must not cover: the rows where the host names a plugin (a
 * dialog's header and its parts, a banner's name chip) and the parts marked
 * with LIST_AVOID_ATTRIBUTE, except one that holds the list's own frame (the
 * plugin's own banner and the slot it sits in).
 */
const LIST_AVOID_SELECTOR = `[data-plugin-dialog-header], [data-plugin-dialog-source], [data-plugin-dialog-menu], [data-plugin-banner-source], [${LIST_AVOID_ATTRIBUTE}]`;

function within(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function intersect(a: Box, b: Box): Box {
  return { left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) };
}

function boxOf(el: Element): Box {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}

const CLIPPING = new Set(['hidden', 'clip', 'auto', 'scroll', 'overlay']);

/**
 * The part of the window an element shows in: its box cut by the window and
 * by every ancestor that clips it (a scrolling panel), up to a fixed one.
 */
function shownArea(el: Element): Box {
  let area = intersect(boxOf(el), { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight });
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const style = getComputedStyle(p);
    if (CLIPPING.has(style.overflowX) || CLIPPING.has(style.overflowY)) area = intersect(area, boxOf(p));
    if (style.position === 'fixed') break;
  }
  return area;
}

/**
 * Where the host draws a frame's list. `anchor` is in the frame's own
 * coordinates, `frame` is the frame's box in the window and `area` the part
 * of the window the frame shows in. The anchor is moved into that area, the
 * list is no wider than it and opens below or above the anchor, so it never
 * stands further from the frame than its own height. `limits.avoid` are boxes
 * the list must not cover (the host's rows naming a plugin, the parts of the
 * app marked as never covered), and `limits.top` the highest it may reach (a
 * frame in a plugin's dialog keeps its list below its own top edge, out of
 * the dialog's header). The list keeps clear of every avoided box: it opens
 * the other way, is shortened, or moves sideways within the area; it needs
 * `limits.minHeight` (default DROPDOWN_MIN_HEIGHT). Null when the frame shows
 * nowhere, or when no place leaves that much room.
 */
export function placeFloatingDropdown(
  anchor: FloatingDropdownRect,
  frame: Pick<Box, 'left' | 'top'>,
  area: Box,
  viewport: { width: number; height: number },
  limits: { avoid?: Box[]; top?: number; minHeight?: number; maxHeight?: number } = {},
): DropdownPlacement | null {
  if (area.right - area.left <= 0 || area.bottom - area.top <= 0) return null;
  const anchorTop = within(frame.top + anchor.top, area.top, area.bottom);
  const anchorBottom = within(frame.top + anchor.bottom, anchorTop, area.bottom);
  const width = Math.min(anchor.width, area.right - area.left);
  if (!(width > 0)) return null;
  const avoid = (limits.avoid ?? []).filter((b) => b.right > b.left && b.bottom > b.top);
  const minHeight = limits.minHeight ?? DROPDOWN_MIN_HEIGHT;

  // In one column: open below or above the anchor, up to the window's edge,
  // `limits.top` or the first avoided box.
  const inColumn = (left: number): DropdownPlacement => {
    const right = left + width;
    const blocking = avoid.filter((b) => b.right > left && b.left < right);
    const downTop = anchorBottom + DROPDOWN_GAP;
    let downEnd = viewport.height - DROPDOWN_EDGE;
    for (const b of blocking) if (b.bottom > downTop) downEnd = Math.min(downEnd, b.top - DROPDOWN_GAP);
    const upBottom = anchorTop - DROPDOWN_GAP;
    let upStart = Math.max(DROPDOWN_EDGE, limits.top ?? DROPDOWN_EDGE);
    for (const b of blocking) if (b.top < upBottom) upStart = Math.max(upStart, b.bottom + DROPDOWN_GAP);
    const below = Math.min(limits.maxHeight ?? DROPDOWN_MAX_HEIGHT, downEnd - downTop);
    const above = Math.min(limits.maxHeight ?? DROPDOWN_MAX_HEIGHT, upBottom - upStart);
    const upward = below < 200 && above > below;
    const maxHeight = upward ? above : below;
    return upward
      ? { left, width, bottom: viewport.height - upBottom, maxHeight }
      : { left, width, top: downTop, maxHeight };
  };

  const wanted = within(frame.left + anchor.left, area.left, area.right - width);
  const first = inColumn(wanted);
  if (first.maxHeight >= minHeight) return first;
  // Moved sideways, just past an avoided box, still within the area: the
  // place with the most room, the nearest to where it was asked for.
  let best: DropdownPlacement | null = null;
  for (const b of avoid) {
    for (const candidate of [b.right + DROPDOWN_GAP, b.left - DROPDOWN_GAP - width]) {
      const left = within(candidate, area.left, area.right - width);
      if (left === wanted) continue;
      const place = inColumn(left);
      if (place.maxHeight < minHeight) continue;
      if (!best || place.maxHeight > best.maxHeight
        || (place.maxHeight === best.maxHeight && Math.abs(left - wanted) < Math.abs(best.left - wanted))) best = place;
    }
  }
  return best;
}

/**
 * Where a frame's list goes now, or null when it can't be drawn: the frame
 * isn't drawn or shows nowhere, or no place keeps clear of the parts the list
 * must not cover with room for two options.
 */
function placeForFrame(wrapperEl: HTMLElement | null, dropdown: Pick<FloatingDropdownState, 'rect' | 'options'>, maxHeight?: number): DropdownPlacement | null {
  if (typeof window === 'undefined') return null;
  const iframe = wrapperEl?.querySelector('iframe') ?? wrapperEl;
  if (!iframe || !isDrawn(iframe)) return null;
  // In a plugin's dialog the list stays below the frame's top, out of the header.
  const layer = wrapperEl?.closest('[data-plugin-dialog-layer]') ?? null;
  // A modal plugin dialog lies over the page behind its backdrop: there only
  // its own header counts. A popover dialog has no backdrop, so the page's
  // marked parts around it count too.
  const behindBackdrop = !!layer && !layer.hasAttribute('data-plugin-dialog-popover');
  const area = shownArea(iframe);
  return placeFloatingDropdown(
    dropdown.rect,
    iframe.getBoundingClientRect(),
    area,
    { width: window.innerWidth, height: window.innerHeight },
    {
      avoid: [...document.querySelectorAll(LIST_AVOID_SELECTOR)]
        // A part that holds the frame is the plugin's own banner or slot: its
        // list may open there. Every other marked part counts.
        .filter((el) => !(wrapperEl && el.contains(wrapperEl)))
        .filter((el) => !behindBackdrop || !!layer?.contains(el))
        .map(boxOf),
      minHeight: minListHeight(dropdown.options.length),
      ...(maxHeight ? { maxHeight: Math.max(maxHeight, DROPDOWN_MAX_HEIGHT) } : {}),
      ...(layer ? { top: area.top } : {}),
    },
  );
}

/** Whether the element is drawn: not hidden by its own style or an ancestor's. */
function isDrawn(el: Element): boolean {
  for (let n: Element | null = el; n; n = n.parentElement) {
    const style = getComputedStyle(n);
    if (style.display === 'none') return false;
    if (n === el && style.visibility === 'hidden') return false;
  }
  return true;
}

function FloatingDropdownPortal({
  dropdown,
  pluginName,
  wrapperEl,
  onSelect,
  onHighlight,
  onDismiss,
  onPressStart,
  onPressEnd,
}: {
  dropdown: FloatingDropdownState;
  pluginName: string;
  wrapperEl: HTMLElement | null;
  onSelect: (option: FloatingDropdownOption) => void;
  onHighlight: (index: number) => void;
  onDismiss: (reason: 'outside' | 'scroll' | 'resize') => void;
  /** A press in the list starts and ends: the pick reaches the frame before the focus is read again. */
  onPressStart: () => void;
  onPressEnd: () => void;
}) {
  const t = useTranslations('plugin_surfaces');
  const tSource = useTranslations('plugins.dialog');
  const locale = useLocale();
  const dropdownRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<(HTMLDivElement | null)[]>([]);

  // In window coordinates, inside the part of the window the frame shows in,
  // only for a frame that is drawn, and never over a row naming a plugin or a
  // part of the app marked as never covered.
  const place = placeForFrame(wrapperEl, dropdown);

  // Auto-scroll highlighted option into view
  useEffect(() => {
    const i = dropdown.highlightedIndex;
    if (i >= 0 && optionRefs.current[i]) {
      optionRefs.current[i]?.scrollIntoView({ block: 'nearest' });
    }
  }, [dropdown.highlightedIndex]);

  // Outside click and scroll handling
  useOutsidePress(true, [dropdownRef], () => onDismiss('outside'), { capture: true });
  useEffect(() => {
    const onScroll = (e: Event) => {
      if (dropdownRef.current && dropdownRef.current.contains(e.target as Node)) {
        return; // Allow scroll inside the dropdown listbox itself
      }
      onDismiss('scroll');
    };
    const onResize = () => onDismiss('resize');

    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [onDismiss]);

  if (typeof document === 'undefined' || !place) return null;
  // A frame in a plugin dialog gets its list in that dialog's outer element
  // (plugin-dialog-host.tsx), so a dialog drawn above that one is above the
  // list too.
  const layer = wrapperEl?.closest<HTMLElement>('[data-plugin-dialog-layer]') ?? document.body;
  const label = dropdown.ariaLabel?.trim();

  return createPortal(
    <div
      ref={dropdownRef}
      id={`plugin-dropdown-${dropdown.id}`}
      role="listbox"
      aria-multiselectable={dropdown.multiple || undefined}
      aria-label={label ? t('dropdown_list_labelled', { label, name: pluginName }) : t('dropdown_list', { name: pluginName })}
      style={{
        position: 'fixed',
        left: `${place.left}px`,
        top: place.top !== undefined ? `${place.top}px` : undefined,
        bottom: place.bottom !== undefined ? `${place.bottom}px` : undefined,
        width: `${place.width}px`,
        maxHeight: `${place.maxHeight}px`,
        // Under the toasts (z-index 99999), so a toast's line naming its plugin stays readable.
        zIndex: 99990,
      }}
      className="overflow-auto rounded-md border border-border bg-popover text-popover-foreground shadow-lg p-1 focus:outline-none animate-in fade-in-50 zoom-in-95 duration-100"
      onPointerDown={onPressStart}
      onMouseDown={onPressStart}
      onClick={onPressEnd}
    >
      {/* Whose list it is, in a row the options scroll under and the plugin's text can't change. */}
      <div
        aria-hidden="true"
        data-plugin-dropdown-source=""
        className="sticky -top-1 z-[1] -mx-1 -mt-1 mb-1 flex items-center gap-1 border-b border-border bg-popover px-3 py-1 text-2xs text-muted-foreground"
      >
        <Puzzle className="h-3 w-3 flex-shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">{tSource('from_plugin', { name: pluginName })}</span>
      </div>
      {dropdown.options.length === 0 ? (
        <div className="px-2 py-2 text-xs text-muted-foreground text-center" role="status">
          {kitStringFor(locale, 'no_results')}
        </div>
      ) : (
        dropdown.options.map((opt, i) => {
          const isSelected = dropdown.multiple
            ? dropdown.selectedValues.includes(opt.value)
            : opt.value === dropdown.singleValue;
          const isHighlighted = dropdown.highlightedIndex === i;
          return (
            <div
              key={opt.value}
              ref={(el) => { optionRefs.current[i] = el; }}
              id={`plugin-dropdown-${dropdown.id}-opt-${i}`}
              role="option"
              aria-selected={isSelected}
              aria-disabled={opt.disabled}
              onMouseDown={(e) => {
                // Prevent stealing focus from the input in the iframe
                e.preventDefault();
              }}
              onClick={() => {
                if (opt.disabled) return;
                onSelect(opt);
              }}
              onMouseEnter={() => {
                onHighlight(i);
              }}
              className={cn(
                // scroll-mt: an option scrolled to with the keys stays clear of the name row.
                'relative flex cursor-pointer select-none items-center justify-between rounded-sm px-2 py-1.5 text-sm transition-colors scroll-mt-7',
                isHighlighted ? 'bg-accent text-accent-foreground' : 'text-foreground',
                isSelected && 'font-medium',
                opt.disabled && 'pointer-events-none opacity-50',
              )}
            >
              <span className="truncate">{opt.label}</span>
              {isSelected && <Check className="w-4 h-4 ms-2 shrink-0 text-primary" aria-hidden="true" />}
            </div>
          );
        })
      )}
    </div>,
    layer,
  );
}
