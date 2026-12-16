'use client';

// The full-screen plugin views that don't depend on one screen's data, drawn
// once for the whole app (inside PluginDialogHost): a plugin's side-panel and
// its navigation-rail-bottom frame on a phone, and the app-side-panel where
// the view it belongs to can't dock it (phones, Settings below 1024 px).
// Their entries: PluginPhoneMenuEntries in the phone header's ⋮ menu, and the
// app side panel's own button in the phone header.

import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { ContextMenuItem } from '@/components/ui/context-menu';
import { Puzzle } from '@/components/icons';
import { usePluginSlotOffers } from '@/hooks/use-plugin-slot-offers';
import { onPanelRequest } from '@/lib/plugin-sandbox/panel-requests';
import { closePhoneView, currentPhoneView, openPhoneView, subscribePhoneView } from '@/lib/plugin-sandbox/phone-views';
import { get as getActivePlugin } from '@/lib/plugin-sandbox/registry';
import { pluginDeviceType, useUIStore } from '@/stores/ui-store';
import { useAppSidePanelDialogEntry } from './app-side-panel';
import { PluginIframeSlot } from './plugin-iframe-slot';
import { noteViewOpener, PluginPhoneView } from './plugin-phone-view';
import { usePluginSidePanelEntries } from './plugin-side-panels';
import { useShownPluginIds } from './use-shown-offers';

const NO_PROPS: Record<string, unknown> = {};
const NO_OFFERS: readonly { pluginId: string; hasShouldShow: boolean }[] = [];

export function usePhoneView() {
  return useSyncExternalStore(subscribePhoneView, currentPhoneView, () => null);
}

export function PluginPhoneViewHost() {
  const view = usePhoneView();
  const isPhone = useUIStore(pluginDeviceType) === 'mobile';
  const sidePanels = usePluginSidePanelEntries();
  const railOffers = usePluginSlotOffers('navigation-rail-bottom');
  const appEntry = useAppSidePanelDialogEntry();
  const appOffers = usePluginSlotOffers('app-side-panel');

  // api.ui.openPanel('side-panel') on a phone, where no panel is docked.
  const state = useRef({ isPhone, sidePanels, view });
  state.current = { isPhone, sidePanels, view };
  useEffect(() => onPanelRequest((request) => {
    if (request.slot !== 'side-panel') return null;
    const now = state.current;
    if (!now.isPhone || !now.sidePanels.some((e) => e.pluginId === request.pluginId)) return null;
    const isOpen = now.view?.slot === 'side-panel' && now.view.pluginId === request.pluginId;
    const want = request.mode === 'open' ? true : request.mode === 'close' ? false : !isOpen;
    if (want) openPhoneView('side-panel', request.pluginId);
    else closePhoneView(request.pluginId);
    return want;
  }), []);

  // A view whose plugin went away, or whose place docks again (a phone
  // turned into a tablet, Settings widened), closes.
  const gone = !!view && (
    view.slot === 'side-panel' ? !isPhone || !sidePanels.some((e) => e.pluginId === view.pluginId)
      : view.slot === 'navigation-rail-bottom' ? !isPhone || !railOffers.some((o) => o.pluginId === view.pluginId)
        : !appEntry || !appOffers.some((o) => o.pluginId === view.pluginId)
  );
  useEffect(() => {
    if (gone) closePhoneView(view?.pluginId);
  }, [gone, view]);

  const sideProps = useMemo(() => ({ focusRequest: view?.focusRequest ?? 0 }), [view?.focusRequest]);
  const appProps = useMemo(
    () => (appEntry ? { view: appEntry.view, context: appEntry.context, focusRequest: view?.focusRequest ?? 0 } : NO_PROPS),
    [appEntry, view?.focusRequest],
  );

  if (!view || gone) return null;
  const close = () => closePhoneView(view.pluginId);
  if (view.slot === 'side-panel') {
    const entry = sidePanels.find((e) => e.pluginId === view.pluginId);
    return (
      <PluginPhoneView pluginId={view.pluginId} slot="side-panel" title={entry?.title} onClose={close}>
        <PluginIframeSlot key={view.pluginId} pluginId={view.pluginId} slot="side-panel" extraProps={sideProps} fill={!!entry?.fill} hostShowsTitle />
      </PluginPhoneView>
    );
  }
  if (view.slot === 'navigation-rail-bottom') {
    return (
      <PluginPhoneView pluginId={view.pluginId} slot="navigation-rail-bottom" onClose={close}>
        <PluginIframeSlot key={view.pluginId} pluginId={view.pluginId} slot="navigation-rail-bottom" />
      </PluginPhoneView>
    );
  }
  const offer = appOffers.find((o) => o.pluginId === view.pluginId);
  return (
    <PluginPhoneView pluginId={view.pluginId} slot="app-side-panel" onClose={close}>
      <PluginIframeSlot key={view.pluginId} pluginId={view.pluginId} slot="app-side-panel" extraProps={appProps} fill={!!offer?.fill} hostShowsTitle />
    </PluginPhoneView>
  );
}

/**
 * Entries for the phone header's ⋮ menu: each plugin's side panel (its title
 * and icon from api.ui.setSidePanel, as in the rail) and each plugin's
 * navigation-rail-bottom frame (its name), which have no place of their own
 * on a phone. Nothing above a phone.
 */
export function PluginPhoneMenuEntries({ onRan }: { onRan: () => void }) {
  const isPhone = useUIStore(pluginDeviceType) === 'mobile';
  const sidePanels = usePluginSidePanelEntries();
  const sideOffers = usePluginSlotOffers('side-panel');
  const shownSide = useShownPluginIds(isPhone ? sideOffers : NO_OFFERS, 'side-panel', NO_PROPS);
  const railOffers = usePluginSlotOffers('navigation-rail-bottom');
  const shownRail = useShownPluginIds(isPhone ? railOffers : NO_OFFERS, 'navigation-rail-bottom', NO_PROPS);
  if (!isPhone) return null;
  return (
    <>
      {sidePanels.filter((e) => shownSide.includes(e.pluginId)).map((entry) => (
        <ContextMenuItem
          key={`side:${entry.pluginId}`}
          icon={entry.Icon}
          label={entry.title}
          testId={`plugin-phone-entry-side-panel-${entry.pluginId}`}
          onClick={() => { noteViewOpener(null); onRan(); openPhoneView('side-panel', entry.pluginId); }}
        />
      ))}
      {shownRail.map((pluginId) => (
        <ContextMenuItem
          key={`rail:${pluginId}`}
          icon={Puzzle}
          label={getActivePlugin(pluginId)?.plugin.name ?? pluginId}
          testId={`plugin-phone-entry-navigation-rail-bottom-${pluginId}`}
          onClick={() => { noteViewOpener(null); onRan(); openPhoneView('navigation-rail-bottom', pluginId); }}
        />
      ))}
    </>
  );
}
