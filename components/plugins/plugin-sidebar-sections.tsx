'use client';

import { useId, useMemo, useState, useSyncExternalStore } from 'react';
import { ChevronDown, ChevronRight, iconForName } from '@/components/icons';
import { actionIcon } from '@/components/plugins/plugin-actions';
import { get as getActivePlugin, offersForSlot, subscribe } from '@/lib/plugin-sandbox/registry';
import { sectionTitle, subscribeSectionTitles } from '@/lib/plugin-sandbox/section-titles';
import { SIDEBAR_SECTION_COLLAPSED_PREFIX } from '@/lib/plugin-sandbox/host-keys';
import { rowBadgeText, sidebarSections, subscribeSidebarSections, type DrawnSidebarSection } from '@/lib/plugin-sandbox/sidebar-sections';
import { runPluginAction } from '@/lib/plugin-sandbox/actions';
import { whenPluginRunning } from '@/lib/plugin-sandbox/when-running';
import { offersNow } from '@/lib/plugin-sandbox/slot-narrowing';
import { TONE_TEXT_CLASS } from '@/lib/plugin-sandbox/surface-data';
import { SidebarRow, getIconClass } from '@/components/layout/sidebar/sidebar-row';
import { SECTION_HEADER_BUTTON_CLASS, SidebarSectionHeader } from '@/components/layout/sidebar/section-header';
import { IconButton } from '@/components/ui/icon-button';
import { usePluginStore } from '@/stores/plugin-store';
import { cn } from '@/lib/cn';
import { FOLDER_CHEVRON_SLOT, FOLDER_ROW_PX_BASE } from '@/components/boot-skeleton/mail-skeleton';
import { PluginIframeSlot } from './plugin-iframe-slot';

const STORAGE_PREFIX = SIDEBAR_SECTION_COLLAPSED_PREFIX;
// The empty line starts where the rows' labels do: the row's 2px start
// border, its padding, the chevron's slot, the 16px icon and the 8px gap.
const EMPTY_INDENT = 2 + FOLDER_ROW_PX_BASE + FOLDER_CHEVRON_SLOT + 16 + 8;

function readCollapsed(pluginId: string): boolean {
  try {
    return localStorage.getItem(STORAGE_PREFIX + pluginId) === '1';
  } catch {
    return false;
  }
}

function writeCollapsed(pluginId: string, collapsed: boolean): void {
  try {
    if (collapsed) localStorage.setItem(STORAGE_PREFIX + pluginId, '1');
    else localStorage.removeItem(STORAGE_PREFIX + pluginId);
  } catch {
    // Storage may be blocked; the section just opens expanded next time.
  }
}

function useCollapsed(pluginId: string): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState(() => readCollapsed(pluginId));
  const toggle = () => {
    setCollapsed((prev) => {
      writeCollapsed(pluginId, !prev);
      return !prev;
    });
  };
  return [collapsed, toggle];
}

/** The header's name: what the plugin set, else its name (also before it runs). */
function usePluginSectionName(pluginId: string, given?: string): string {
  const title = useSyncExternalStore(subscribeSectionTitles, () => sectionTitle(pluginId), () => undefined);
  const storedName = usePluginStore((s) => s.plugins.find((p) => p.id === pluginId)?.name);
  return given || title || getActivePlugin(pluginId)?.plugin.name || storedName || pluginId;
}

function PluginSidebarSection({ pluginId, extraProps }: { pluginId: string; extraProps: Record<string, unknown> }) {
  const [collapsed, toggle] = useCollapsed(pluginId);
  const bodyId = useId();
  const name = usePluginSectionName(pluginId);
  const hasActions = !!getActivePlugin(pluginId)?.slotOffers.some((o) => o.name === 'sidebar-section-actions') && offersNow(pluginId, 'sidebar-section-actions');

  return (
    <div data-plugin-sidebar-section={pluginId}>
      {/* A separate action slot keeps buttons aligned with the host-owned
          heading. Never put interactive controls inside the collapse button. */}
      <div className="flex w-full items-end pb-1 pt-5 px-3 min-w-0">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={!collapsed}
          aria-controls={bodyId}
          className="group flex flex-1 min-w-0 items-center select-none rounded-sm hover:bg-muted/40 transition-colors"
        >
          {collapsed ? (
            <ChevronRight className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
          )}
          <span className="ms-1.5 text-sm font-semibold text-foreground truncate">{name}</span>
        </button>
        {hasActions && !collapsed && (
          <div data-plugin-sidebar-actions={pluginId} className="ms-auto shrink-0 ps-1 flex items-center">
            <PluginIframeSlot pluginId={pluginId} slot="sidebar-section-actions" />
          </div>
        )}
      </div>
      {/* A collapsed section has no iframe at all, so it costs nothing. */}
      <div id={bodyId} hidden={collapsed}>
        {!collapsed && <PluginIframeSlot pluginId={pluginId} slot="sidebar-section" extraProps={extraProps} />}
      </div>
    </div>
  );
}

/** A click on a row or a header button; one on a section drawn before the plugin runs waits for it. */
function click(pluginId: string, actionId: string, place: 'row' | 'header'): void {
  const surface = 'sidebar-rows';
  void whenPluginRunning(pluginId).then((running) => {
    if (running) void runPluginAction(pluginId, surface, actionId, { place });
  });
}

/** A section a plugin gave as data: the sidebar's own header and rows, no frame. */
function PluginDataSidebarSection({ section }: { section: DrawnSidebarSection }) {
  const { pluginId } = section;
  const [collapsed, toggle] = useCollapsed(pluginId);
  const name = usePluginSectionName(pluginId, section.title);
  const colorful = false;
  return (
    <div data-plugin-sidebar-section={pluginId} data-plugin-sidebar-rows="">
      <SidebarSectionHeader
        label={name}
        expanded={!collapsed}
        onToggle={toggle}
        isCollapsed={false}
        actions={!collapsed && section.actions.length > 0 ? section.actions.map((action) => {
          const Icon = actionIcon(action.icon);
          return (
            <IconButton
              key={action.id}
              label={action.label}
              onClick={() => click(pluginId, action.id, 'header')}
              className={SECTION_HEADER_BUTTON_CLASS}
              data-plugin-sidebar-action={action.id}
            >
              <Icon className="w-3.5 h-3.5" />
            </IconButton>
          );
        }) : undefined}
      />
      {!collapsed && (
        <div role="list">
          {section.rows.length === 0 && section.empty ? (
            <p className="pe-3 py-1 text-sm text-muted-foreground" style={{ paddingInlineStart: EMPTY_INDENT }} data-plugin-sidebar-empty="">{section.empty}</p>
          ) : section.rows.map((row) => {
            const Icon = row.icon ? iconForName(row.icon) : undefined;
            return (
              <div role="listitem" key={row.id}>
                <SidebarRow
                  icon={Icon
                    ? <Icon aria-hidden className={row.tone && row.tone !== 'neutral' ? cn('w-4 h-4 flex-shrink-0', TONE_TEXT_CLASS[row.tone]) : getIconClass(false, false, colorful)} />
                    : null}
                  label={row.label}
                  title={row.title}
                  rowTestId="plugin-sidebar-row"
                  testName={row.id}
                  isCollapsed={false}
                  onClick={() => click(pluginId, row.id, 'row')}
                  trailing={(row.detail || row.badge) ? (
                    <span className="ms-2 flex-shrink-0 flex items-baseline gap-1.5 min-w-0 max-w-[45%]">
                      {row.detail && <bdi className="truncate text-xs text-muted-foreground">{row.detail}</bdi>}
                      {row.badge !== undefined && <span className="text-xs font-semibold tabular-nums text-foreground">{rowBadgeText(row.badge)}</span>}
                    </span>
                  ) : undefined}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * The `sidebar-section` slot and the `sidebar-rows` data surface: one
 * collapsible section per plugin in the mail sidebar, below the folders and
 * tags. A frame section's header carries the title the plugin set
 * (api.ui.setSectionTitle), or its name; a data section (api.ui.setSidebarSection)
 * is drawn with the sidebar's own header and rows and takes the place of the
 * plugin's frame. Whether a section is folded is remembered per plugin in
 * this browser.
 */
export function PluginSidebarSections({ mailboxId }: { mailboxId: string | null }) {
  const getSnapshot = () => offersForSlot('sidebar-section');
  const offers = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const dataSections = useSyncExternalStore(subscribeSidebarSections, sidebarSections, sidebarSections);
  const extraProps = useMemo(() => ({ mailboxId }), [mailboxId]);

  if (offers.length === 0 && dataSections.length === 0) return null;

  const asData = new Set(dataSections.map((s) => s.pluginId));
  // By order; frame sections first among equals, as they came before.
  const items = [
    ...offers.filter((o) => !asData.has(o.pluginId)).map((o) => ({ pluginId: o.pluginId, order: o.order, section: null })),
    ...dataSections.map((section) => ({ pluginId: section.pluginId, order: section.order ?? 100, section })),
  ].map((item, i) => ({ ...item, i })).sort((a, b) => a.order - b.order || a.i - b.i);

  return (
    <div data-plugin-slot="sidebar-section">
      {items.map((item) => (item.section
        ? <PluginDataSidebarSection key={item.pluginId} section={item.section} />
        : <PluginSidebarSection key={item.pluginId} pluginId={item.pluginId} extraProps={extraProps} />))}
    </div>
  );
}
