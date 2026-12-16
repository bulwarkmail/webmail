'use client';

// Menu entries that open a plugin's panel where the panel has no room: on a
// phone, the reader's More panel and a conversation message's ⋮ list each
// plugin's email-detail-sidebar, the composer's Options its composer panels.
// One entry per plugin (its name, the panel icon); the panel opens over the
// whole screen (plugin-phone-view.tsx). Only plugins whose shouldShow says
// yes get one, and nothing shows above a phone.

import { usePluginSlotOffers } from '@/hooks/use-plugin-slot-offers';
import { requestPanel, type PanelSlot } from '@/lib/plugin-sandbox/panel-requests';
import { get as getActivePlugin } from '@/lib/plugin-sandbox/registry';
import { pluginDeviceType, useUIStore } from '@/stores/ui-store';
import { ContextMenuItem } from '@/components/ui/context-menu';
import { PanelRight } from '@/components/icons';
import { cn } from '@/lib/cn';
import { useShownPluginIds } from './use-shown-offers';
import { noteViewOpener } from './plugin-phone-view';

const NO_OFFERS: readonly { pluginId: string; hasShouldShow: boolean }[] = [];

export interface PluginPanelOpenEntriesProps {
  slot: PanelSlot;
  /** What the panel's frame would get, for the plugins' shouldShow; keep it memoised. */
  props: Record<string, unknown>;
  /** `menu`: rows of a context menu; `panel`: rows of a phone panel (the reader's More). */
  variant: 'menu' | 'panel';
  /** Called before the panel opens (close the menu). */
  onRan?: () => void;
  /** Open it here instead of through api.ui.openPanel's route (a conversation message's own panel). */
  onOpen?: (pluginId: string) => void;
  composerId?: string;
  /** A line above the entries, in the `panel` variant. */
  separated?: boolean;
}

export function usePanelEntryPluginIds(slot: PanelSlot, props: Record<string, unknown>): string[] {
  const isPhone = useUIStore(pluginDeviceType) === 'mobile';
  const offers = usePluginSlotOffers(slot);
  return useShownPluginIds(isPhone ? offers : NO_OFFERS, slot, props);
}

export function PluginPanelOpenEntries({ slot, props, variant, onRan, onOpen, composerId, separated = true }: PluginPanelOpenEntriesProps) {
  const ids = usePanelEntryPluginIds(slot, props);
  if (ids.length === 0) return null;
  const open = (pluginId: string, entry: Element | null) => {
    noteViewOpener(entry);
    onRan?.();
    if (onOpen) onOpen(pluginId);
    else requestPanel(pluginId, slot, 'open', composerId ? { composerId } : undefined);
  };
  const nameOf = (pluginId: string) => getActivePlugin(pluginId)?.plugin.name ?? pluginId;
  if (variant === 'menu') {
    return (
      <>
        {ids.map((pluginId) => (
          <ContextMenuItem
            key={pluginId}
            icon={PanelRight}
            label={nameOf(pluginId)}
            testId={`plugin-panel-entry-${slot}-${pluginId}`}
            onClick={() => open(pluginId, null)}
          />
        ))}
      </>
    );
  }
  return (
    <>
      {separated && <div className="h-px bg-border my-1" />}
      {ids.map((pluginId) => (
        <button
          key={pluginId}
          type="button"
          role="menuitem"
          data-testid={`plugin-panel-entry-${slot}-${pluginId}`}
          onClick={(e) => open(pluginId, e.currentTarget)}
          className={cn('w-full px-4 py-3 min-h-[44px] text-sm text-start hover:bg-muted text-foreground flex items-center gap-3')}
        >
          <PanelRight className="w-5 h-5 rtl:-scale-x-100" />
          {nameOf(pluginId)}
        </button>
      ))}
    </>
  );
}
