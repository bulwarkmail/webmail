"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { choiceFormat, usePersistedState, widthFormat } from "@/hooks/use-persisted-state";
import { usePluginSlotOffers } from "@/hooks/use-plugin-slot-offers";
import { onPanelRequest } from "@/lib/plugin-sandbox/panel-requests";
import { cn } from "@/lib/cn";
import { PluginSlot } from "@/components/plugins/plugin-slot";
import { PluginPanelToggle, panelLabelOf, panelShortcutOf } from "@/components/plugins/app-side-panel";
import { ResizeHandle } from "@/components/layout/resize-handle";
import { useFrameEscape } from "@/components/plugins/use-frame-escape";
import { PluginIframeSlot } from "@/components/plugins/plugin-iframe-slot";
import { PluginPhoneView } from "@/components/plugins/plugin-phone-view";
import { PluginPanelOpenEntries } from "@/components/plugins/plugin-panel-entries";

/** The panel's width, as its handle keeps it. */
const DETAIL_SIDEBAR_WIDTH_FORMAT = widthFormat(200, 500);
/** Narrowest the message may get next to the panel before the panel collapses. */
const MIN_READER_WIDTH = 480;

interface PluginDetailPanelInput {
  isMobile: boolean;
  mvViewer: boolean;
  /** The reader's root, whose width the panel shares with the message. */
  viewerRootEl: HTMLDivElement | null;
}

/**
 * The reader's plugin side panel (the email-detail-sidebar slot): open or
 * folded and its width, kept across opens and sessions so it reopens the way
 * the user left it; plugins opening it (api.ui.openPanel); and its button at
 * the end of the toolbar row.
 */
export function usePluginDetailPanel({ isMobile, mvViewer, viewerRootEl }: PluginDetailPanelInput) {
  const detailSlots = usePluginSlotOffers('email-detail-sidebar');
  const hasDetailSidebar = detailSlots.length > 0;
  const [detailFocusRequest, setDetailFocusRequest] = useState(0);
  // The user's choice; until they make one, a panel whose plugin asked to
  // start folded (a chat opened on demand) is folded, the rest open.
  const [detailSidebarChoice, setDetailSidebarCollapsed] = usePersistedState<boolean | null>('emailDetailSidebarCollapsed', null, choiceFormat);
  const detailSidebarCollapsed = detailSidebarChoice ?? detailSlots.some((o) => o.startFolded);
  const [detailSidebarWidth, setDetailSidebarWidth] = usePersistedState('emailDetailSidebarWidth', 280, DETAIL_SIDEBAR_WIDTH_FORMAT);
  const detailSidebarWidthRef = useRef(detailSidebarWidth);
  // The panel takes its width from the message. When that would leave the
  // message too narrow to read (three panes on a laptop), the panel starts
  // collapsed; opening it anyway is still the user's call.
  const [viewerWidth, setViewerWidth] = useState(0);
  const [detailSidebarForcedOpen, setDetailSidebarForcedOpen] = useState(false);
  useEffect(() => {
    if (!hasDetailSidebar || !viewerRootEl || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const width = Math.round(entries[0]?.contentRect.width ?? 0);
      setViewerWidth(width);
    });
    ro.observe(viewerRootEl);
    return () => ro.disconnect();
  }, [hasDetailSidebar, viewerRootEl]);
  const readerTooNarrow = viewerWidth > 0 && viewerWidth - detailSidebarWidth < MIN_READER_WIDTH;
  const sidebarCollapsed = detailSidebarCollapsed || (readerTooNarrow && !detailSidebarForcedOpen);
  // Opened by hand while the message is too narrow for it: the panel lies over
  // the message instead of squeezing it.
  const sidebarOverlay = !sidebarCollapsed && readerTooNarrow;
  // Plugins opening their panel (api.ui.openPanel): the same as the user's
  // click on the toggle, plus a new focusRequest for the slot.
  // On a phone there is no room beside the message: one plugin's panel at a
  // time opens over the whole screen, from the More panel or on request.
  const [phonePanel, setPhonePanel] = useState<string | null>(null);
  const phoneOpen = isMobile && phonePanel && detailSlots.some((o) => o.pluginId === phonePanel) ? phonePanel : null;
  const detailPanelRef = useRef({ hasDetailSidebar, sidebarCollapsed, readerTooNarrow, isMobile, phoneOpen, detailSlots });
  detailPanelRef.current = { hasDetailSidebar, sidebarCollapsed, readerTooNarrow, isMobile, phoneOpen, detailSlots };
  // The toolbar's panel button, like a plugin's request: opening focuses the panel.
  const toggleDetailSidebar = () => {
    if (sidebarCollapsed) {
      setDetailSidebarCollapsed(false);
      if (readerTooNarrow) setDetailSidebarForcedOpen(true);
      setDetailFocusRequest((n) => n + 1);
    } else {
      setDetailSidebarCollapsed(true);
      setDetailSidebarForcedOpen(false);
    }
  };
  // The one button that shows and hides the plugin side panel, at the end of
  // the toolbar row in every state of the reader (message, loading, none, scheduled).
  // The same button as in the other views' side panels (app-side-panel.tsx).
  const toggleRef = useRef<HTMLButtonElement>(null);
  // Escape in the panel's frame: the panel folds and the focus goes to this button.
  const close = () => {
    setDetailSidebarCollapsed(true);
    setDetailSidebarForcedOpen(false);
    requestAnimationFrame(() => toggleRef.current?.focus({ preventScroll: true }));
  };
  const toggle = hasDetailSidebar && !isMobile ? (
    <PluginPanelToggle open={!sidebarCollapsed} onClick={toggleDetailSidebar} buttonRef={toggleRef} className={cn(mvViewer && "order-10")} shortcut={panelShortcutOf(detailSlots.map((o) => o.pluginId))} />
  ) : null;
  useEffect(() => onPanelRequest((request) => {
    if (request.slot !== 'email-detail-sidebar') return null;
    const state = detailPanelRef.current;
    if (!state.hasDetailSidebar) return null;
    if (state.isMobile) {
      if (!state.detailSlots.some((o) => o.pluginId === request.pluginId)) return null;
      const isOpen = state.phoneOpen === request.pluginId;
      const want = request.mode === 'open' ? true : request.mode === 'close' ? false : !isOpen;
      if (want) {
        setPhonePanel(request.pluginId);
        setDetailFocusRequest((n) => n + 1);
      } else if (isOpen) {
        setPhonePanel(null);
      }
      return want;
    }
    const isOpen = !state.sidebarCollapsed;
    const wantOpen = request.mode === 'open' ? true : request.mode === 'close' ? false : !isOpen;
    if (wantOpen) {
      setDetailSidebarCollapsed(false);
      if (state.readerTooNarrow) setDetailSidebarForcedOpen(true);
      setDetailFocusRequest((n) => n + 1);
    } else {
      setDetailSidebarCollapsed(true);
      setDetailSidebarForcedOpen(false);
    }
    return wantOpen;
  }), [setDetailSidebarCollapsed]);

  return {
    hasPanel: hasDetailSidebar,
    /** Bumped whenever the panel is opened, so its plugin can take the focus. */
    focusRequest: detailFocusRequest,
    toggle,
    isMobile,
    slots: detailSlots,
    collapsed: sidebarCollapsed,
    overlay: sidebarOverlay,
    width: detailSidebarWidth,
    setWidth: setDetailSidebarWidth,
    widthRef: detailSidebarWidthRef,
    viewerWidth,
    close,
    /** The plugin whose panel covers the screen on a phone, or null. */
    phoneOpen,
    closePhone: () => setPhonePanel(null),
  };
}

/**
 * The panel itself, docked next to the message or over it when the message is
 * too narrow. Rendered only while a plugin offers one and not on a phone
 * (`hasPanel`, `isMobile`): the reader draws it on every commit otherwise.
 */
export function PluginDetailPanel({ panel, extraProps, label }: {
  panel: ReturnType<typeof usePluginDetailPanel>;
  extraProps: Record<string, unknown>;
  label: string;
}) {
  const {
    slots: detailSlots, collapsed: sidebarCollapsed, overlay: sidebarOverlay,
    width: detailSidebarWidth, setWidth: setDetailSidebarWidth, widthRef: detailSidebarWidthRef, viewerWidth,
  } = panel;
  const pluginDetailProps = extraProps;
  const panelRef = useRef<HTMLDivElement>(null);
  useFrameEscape(panelRef, panel.close);
  // What the More panel's entries ask the plugins' shouldShow with.
  usePublishReaderPanelProps(panel.isMobile ? pluginDetailProps : null);
  if (panel.isMobile) {
    const pluginId = panel.phoneOpen;
    if (!pluginId) return null;
    const offer = detailSlots.find((o) => o.pluginId === pluginId);
    return (
      <PluginPhoneView pluginId={pluginId} slot="email-detail-sidebar" onClose={panel.closePhone}>
        <PluginIframeSlot key={pluginId} pluginId={pluginId} slot="email-detail-sidebar" extraProps={pluginDetailProps} fill={!!offer?.fill} hostShowsTitle />
      </PluginPhoneView>
    );
  }
  return (
    <div className="contents" data-reader-side-panel="">
      {!sidebarCollapsed && (
        <>
          {!sidebarOverlay && (
            <ResizeHandle
              pane="sidePanel"
              value={detailSidebarWidth}
              min={200}
              max={500}
              onResizeStart={() => { detailSidebarWidthRef.current = detailSidebarWidth; }}
              onResize={(delta) => {
                const newWidth = Math.max(200, Math.min(500, detailSidebarWidthRef.current - delta));
                setDetailSidebarWidth(newWidth);
              }}
              onResizeEnd={() => { detailSidebarWidthRef.current = detailSidebarWidth; }}
              onDoubleClick={() => setDetailSidebarWidth(280)}
            />
          )}
          <div
            ref={panelRef}
            role="complementary"
            aria-label={panelLabelOf(detailSlots.map((o) => o.pluginId), label)}
            data-plugin-detail-panel={sidebarOverlay ? 'overlay' : 'docked'}
            className={cn(
              "flex flex-col h-full border-s border-border bg-background overflow-hidden",
              sidebarOverlay && "absolute inset-y-0 end-0 z-30 shadow-xl",
            )}
            style={sidebarOverlay
              ? { width: Math.min(detailSidebarWidth, Math.max(200, viewerWidth - 48)) }
              : { width: detailSidebarWidth, minWidth: detailSidebarWidth }}
          >
            <div className="flex-1 min-h-0 overflow-y-auto">
              <PluginSlot name="email-detail-sidebar" extraProps={pluginDetailProps} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// ─── Phones: the entries in the reader's More panel ───────────────

let readerPanelProps: Record<string, unknown> | null = null;
const readerPanelListeners = new Set<() => void>();

function usePublishReaderPanelProps(props: Record<string, unknown> | null) {
  useEffect(() => {
    if (!props) return;
    readerPanelProps = props;
    for (const listener of readerPanelListeners) listener();
    return () => {
      if (readerPanelProps !== props) return;
      readerPanelProps = null;
      for (const listener of readerPanelListeners) listener();
    };
  }, [props]);
}

const subscribeReaderPanelProps = (listener: () => void) => {
  readerPanelListeners.add(listener);
  return () => { readerPanelListeners.delete(listener); };
};

/**
 * What the reader's panel frame gets while a phone shows a message whose
 * plugins have a panel beside it, else null. The phone's More panel reads it
 * itself and mounts ReaderPanelPhoneEntries only then, so a More panel
 * without plugin panels draws no extra component.
 */
export function useReaderPanelPhoneProps(): Record<string, unknown> | null {
  return useSyncExternalStore(subscribeReaderPanelProps, () => readerPanelProps, () => null);
}

/**
 * One entry per plugin with a panel beside the message, for the phone's More
 * panel: each opens that plugin's panel over the whole screen.
 */
export function ReaderPanelPhoneEntries({ props, onRan }: { props: Record<string, unknown>; onRan: () => void }) {
  return <PluginPanelOpenEntries slot="email-detail-sidebar" props={props} variant="panel" onRan={onRan} />;
}
