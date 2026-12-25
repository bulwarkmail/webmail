'use client';

import { useEffect, useId, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from '@/components/icons';
import { NamedIcon } from '@/components/icons/use-named-icon';
import { actionIcon } from '@/components/plugins/plugin-actions';
import { get as getActivePlugin, offersForSlot, subscribe } from '@/lib/plugin-sandbox/registry';
import { sectionTitle, subscribeSectionTitles } from '@/lib/plugin-sandbox/section-titles';
import { SIDEBAR_SECTION_COLLAPSED_PREFIX } from '@/lib/plugin-sandbox/host-keys';
import { onForgetPluginAccount } from '@/lib/plugin-sandbox/storage-scope';
import { rowBadgeText, sidebarSections, subscribeSidebarSections, type DrawnSidebarSection, type SidebarSectionRow } from '@/lib/plugin-sandbox/sidebar-sections';
import { runPluginAction } from '@/lib/plugin-sandbox/actions';
import { whenPluginRunning } from '@/lib/plugin-sandbox/when-running';
import { offersNow } from '@/lib/plugin-sandbox/slot-narrowing';
import { TONE_TEXT_CLASS } from '@/lib/plugin-sandbox/surface-data';
import { SidebarRow, getIconClass } from '@/components/layout/sidebar/sidebar-row';
import { SECTION_HEADER_BUTTON_CLASS, SidebarSectionHeader } from '@/components/layout/sidebar/section-header';
import { IconButton } from '@/components/ui/icon-button';
import { useCalendarStore } from '@/stores/calendar-store';
import { useAuthStore } from '@/stores/auth-store';
import { useCvdColor } from '@/hooks/use-cvd-color';
import { CALENDAR_COLORS } from '@/lib/shared-calendar-colors';
import { sanitizeColor } from '@/lib/calendar-event-color';
import { cn } from '@/lib/cn';
import { FOLDER_CHEVRON_SLOT, FOLDER_ROW_PX_BASE } from '@/components/boot-skeleton/mail-skeleton';
import { PluginIframeSlot } from './plugin-iframe-slot';
import { usePluginDisplayName } from '@/lib/plugin-sandbox/plugin-display';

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
  const storedName = usePluginDisplayName(pluginId);
  return given || title || storedName || pluginId;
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
      {!collapsed && (section.rows.length === 0 ? (
        <div role="list">
          {section.empty && (
            <p className="pe-3 py-1 text-sm text-muted-foreground" style={{ paddingInlineStart: EMPTY_INDENT }} data-plugin-sidebar-empty="">{section.empty}</p>
          )}
        </div>
      ) : rowGroups(section.rows).map((group, gi) => (
        <SidebarRowGroup key={gi} heading={group.heading}>
          {group.rows.map((row) => {
            const dot = row.calendarId !== undefined || row.color !== undefined;
            return (
              <div role="listitem" key={row.id}>
                <SidebarRow
                  icon={dot
                    ? <CalendarDot calendarId={row.calendarId} color={row.color} />
                    : row.icon
                    ? <NamedIcon name={row.icon} aria-hidden className={row.tone && row.tone !== 'neutral' ? cn('w-4 h-4 flex-shrink-0', TONE_TEXT_CLASS[row.tone]) : getIconClass(false, false, colorful)} />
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
        </SidebarRowGroup>
      )))}
    </div>
  );
}

/** Runs of rows under the same group heading, in the plugin's order; rows without a group have none. */
export function rowGroups(rows: readonly SidebarSectionRow[]): { heading?: string; rows: SidebarSectionRow[] }[] {
  const out: { heading?: string; rows: SidebarSectionRow[] }[] = [];
  for (const row of rows) {
    const last = out[out.length - 1];
    if (last && last.heading === row.group) last.rows.push(row);
    else out.push({ heading: row.group, rows: [row] });
  }
  return out;
}

/** A list of rows, under a small heading when the rows have a group ("Today"). */
function SidebarRowGroup({ heading, children }: { heading?: string; children: ReactNode }) {
  const headingId = useId();
  if (!heading) return <div role="list">{children}</div>;
  return (
    <div role="group" aria-labelledby={headingId} data-plugin-sidebar-group="">
      <p id={headingId} className="pe-3 pt-2 pb-0.5 text-xs font-medium text-muted-foreground truncate" style={{ paddingInlineStart: EMPTY_INDENT }}>
        <bdi>{heading}</bdi>
      </p>
      <div role="list">{children}</div>
    </div>
  );
}

/**
 * A calendar's colour as a dot in a row's icon place: the colour the user
 * gave the calendar, else a place in the calendar palette. The colour a
 * calendar had is kept in this browser, so the dot has it from the first
 * render of the next page load, before the calendars are read.
 */
function CalendarDot({ calendarId, color }: { calendarId?: string; color?: number }) {
  const paint = useCvdColor();
  // A calendar without a colour of its own is drawn in the calendar views'
  // default blue (sanitizeColor's fallback), so its dot is that blue too.
  const fromCalendar = useCalendarStore((s) => {
    if (calendarId === undefined) return undefined;
    const calendar = s.calendars.find((c) => c.id === calendarId || c.originalId === calendarId);
    return calendar ? sanitizeColor(calendar.color) : undefined;
  });
  // The calendars are read at sign-in. When that failed, nothing else on the mail view asks again.
  const failed = useCalendarStore((s) => s.calendars.length === 0 && !s.isLoading && s.error !== null);
  const account = useAuthStore((s) => s.activeAccountId);
  useEffect(() => {
    if (calendarId !== undefined && failed) retryCalendars();
  }, [calendarId, failed]);
  useEffect(() => {
    if (calendarId !== undefined && fromCalendar) rememberDotColor(dotKey(account, calendarId), sanitizeColor(fromCalendar));
  }, [account, calendarId, fromCalendar]);
  const hex = calendarId !== undefined
    ? (fromCalendar ? sanitizeColor(fromCalendar) : rememberedDotColor(dotKey(account, calendarId)) ?? paletteColor(color))
    : paletteColor(color);
  return (
    <span aria-hidden className="w-4 h-4 flex-shrink-0 grid place-items-center" data-plugin-sidebar-dot="">
      <span className={cn('w-2.5 h-2.5 rounded-full', !hex && 'bg-muted-foreground/40')} style={hex ? { backgroundColor: paint(hex) } : undefined} />
    </span>
  );
}

function paletteColor(index: number | undefined): string | undefined {
  return index === undefined ? undefined : CALENDAR_COLORS[index % CALENDAR_COLORS.length];
}

const CALENDARS_RETRY_MS = 60_000;
let calendarsRetry: ReturnType<typeof setTimeout> | null = null;
/** Reads the calendars again in a while, once for all dots, unless something else has by then. */
function retryCalendars(): void {
  calendarsRetry ??= setTimeout(() => {
    calendarsRetry = null;
    const { client } = useAuthStore.getState();
    const { calendars, isLoading, fetchCalendars } = useCalendarStore.getState();
    if (client && calendars.length === 0 && !isLoading) void fetchCalendars(client, { background: true });
  }, CALENDARS_RETRY_MS);
}

/** Calendar ids repeat across accounts. */
function dotKey(account: string | null, calendarId: string): string {
  return `${account ?? ''}|${calendarId}`;
}

const DOT_COLORS_KEY = 'plugin-sidebar-calendar-colors';
const MAX_DOT_COLORS = 50;
let dotColors: Record<string, string> | null = null;

// The colours name the account's calendars: they go with a sign-out (and
// with every full one through lib/sign-out-cleanup.ts, where this module
// may not be loaded).
onForgetPluginAccount(() => {
  dotColors = null;
  try { localStorage.removeItem(DOT_COLORS_KEY); } catch { /* nothing kept */ }
});

function dotColorsNow(): Record<string, string> {
  if (dotColors) return dotColors;
  try {
    const parsed = JSON.parse(localStorage.getItem(DOT_COLORS_KEY) ?? '{}') as unknown;
    dotColors = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, string> : {};
  } catch {
    dotColors = {};
  }
  return dotColors;
}

function rememberedDotColor(key: string): string | undefined {
  const value = dotColorsNow()[key];
  return typeof value === 'string' ? sanitizeColor(value, '') || undefined : undefined;
}

function rememberDotColor(calendar: string, hex: string): void {
  const colors = dotColorsNow();
  if (colors[calendar] === hex) return;
  delete colors[calendar];
  colors[calendar] = hex;
  const keys = Object.keys(colors);
  for (const key of keys.slice(0, Math.max(0, keys.length - MAX_DOT_COLORS))) delete colors[key];
  try { localStorage.setItem(DOT_COLORS_KEY, JSON.stringify(colors)); } catch { /* the next load reads the calendars */ }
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
