"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { addDays, isSameDay, startOfDay } from "date-fns";
import {
  CalendarDot,
  CalendarEvent as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Plus,
  Search,
  Users,
  X, ListCheck,
} from "@/components/icons";
import { Link } from "@/i18n/navigation";
import { useAuthStore } from "@/stores/auth-store";
import { useAccountStore } from "@/stores/account-store";
import { useCalendarStore } from "@/stores/calendar-store";
import { defaultTaskList, taskTargets } from "@/lib/calendar-targets";
import { useContactStore, getContactDisplayName, getContactPrimaryEmail } from "@/stores/contact-store";
import { usePolicyStore } from "@/stores/policy-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useTaskStore } from "@/stores/task-store";
import { toast } from "@/stores/toast-store";
import { getTimedEventBoundsForDay } from "@/lib/calendar-utils";
import { requestComposeTo } from "@/lib/protocol-handlers/mailto";
import { soleRecipient } from "@/lib/email-composer-utils";
import { mentionHref } from "@/lib/recipient-mentions";
import { cn } from "@/lib/cn";
import { readableTextOn } from "@/lib/color-transform";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import type { CalendarEvent } from "@/lib/jmap/types";
import { writeSideStripHint } from "@/lib/boot-skeleton/hints";
import { onLayoutCommand } from "@/lib/layout-commands";
import { openAppLink, openPanelNewTask } from "@/lib/open-from-panel";
import { useBuiltInAppsShown } from "@/hooks/use-built-in-apps-shown";
import { navigateInApp } from "@/lib/plugin-sandbox/page-navigation";
import { savePendingMailto } from "@/lib/protocol-handlers/session";
import { useCalendarErrorMessage } from "@/hooks/use-calendar-error-message";
import { useDisplayDateFormatter } from "@/hooks/use-display-date-formatter";
import { usePanelAccounts, usePanelEventColor, usePanelEvents } from "@/hooks/use-panel-events";
import { usePersistedState, type StoredFormat } from "@/hooks/use-persisted-state";
import { usePanelEventMenu } from "@/components/layout/panel-event-menu";
import { useAddressMenu } from "@/components/email/address-context-menu";
import { PanelTaskRows } from "@/components/layout/panel-task-rows";
import { useSidePanelState } from "@/components/layout/side-panel-toggle";
import { TodayView } from "@/components/layout/today-view";
import { useCloseBesideControls } from "@/hooks/use-close-beside-controls";
import { PluginSidePanelBody, SidePanelButton, usePluginSidePanel, useSidePanelWidth } from "@/components/plugins/plugin-side-panels";
import { useNow } from "@/hooks/use-now";
import { displayNow, isDisplayToday } from "@/lib/timezone";

const PANEL_IDS = ["today", "calendar", "tasks", "contacts"] as const;
export type MvSidePanelId = (typeof PANEL_IDS)[number];

const HOUR_PX = 48;

/**
 * What the panel showed last on this device. `view` is the app's view last open.
 * `shown`: that view is `open`, the strip stands alone (`strip`), or the user hid both
 * (`hidden`), with what was there in `back`: the view, the strip alone, or a plugin's panel.
 * `shut` is the start, and what earlier versions stored for a closed panel: no strip unless a
 * plugin has a button in it, and the button opens the view.
 */
interface StoredPanel {
  view: MvSidePanelId;
  shown: "open" | "strip" | "shut" | "hidden";
  back?: string;
}
const BACK_TO_VIEW = "view";
const BACK_TO_STRIP = "strip";
const BACK_TO_PLUGIN = "plugin/";

const PANEL_KEY = "sidePanelView";
/** `view:shown`, and `view:hidden:back`. */
const PANEL_FORMAT: StoredFormat<StoredPanel> = {
  parse: (raw) => {
    const [view, shown, ...back] = raw.split(":");
    if (!(PANEL_IDS as readonly string[]).includes(view)) return undefined;
    if (shown === "hidden") return { view: view as MvSidePanelId, shown, back: back.join(":") };
    return { view: view as MvSidePanelId, shown: shown === "open" || shown === "strip" ? shown : "shut" };
  },
  serialize: ({ view, shown, back }) => (shown === "hidden" ? `${view}:${shown}:${back ?? BACK_TO_VIEW}` : `${view}:${shown}`),
};

/** When what had the focus went with the panel, it goes to the panel's icon, or to the button that shows the strip. */
let focusFrame = 0;
function keepFocus(icon?: string): void {
  // The last one closed decides.
  cancelAnimationFrame(focusFrame);
  focusFrame = requestAnimationFrame(() => {
    if (document.activeElement && document.activeElement !== document.body) return;
    const target = (icon && document.querySelector<HTMLElement>(icon)) || document.querySelector<HTMLElement>("[data-side-panel-toggle], [data-side-rail] button");
    target?.focus({ preventScroll: true });
  });
}
const appIcon = (view: MvSidePanelId) => `[data-side-panel-button="${view}"]`;
const pluginIcon = (pluginId: string) => `[data-plugin-side-panel-button="${CSS.escape(pluginId)}"]`;

/**
 * The one side panel, at the window's end next to the mail: today, the calendar, the task
 * list, the address book and the plugins' panels, one at a time. Mountain View always has
 * its strip of buttons, as Gmail does. In the Pro shell (`pro`) the panel stands beside both
 * panes, and a button of its own (side-panel-toggle.tsx) shows and hides it with its strip.
 * Closing the panel leaves the strip. A plugin with a button in it shows the strip too,
 * unless the user hid it.
 * `pluginsOnly` leaves the apps' panels out (a plugin page: they act on
 * the mail view, which isn't there) and keeps the plugins' side panels.
 */
export function MvSidePanel({ pluginsOnly = false, pro = false }: { pluginsOnly?: boolean; pro?: boolean } = {}) {
  const t = useTranslations("sidebar");
  const tCal = useTranslations("calendar");
  const client = useAuthStore((s) => s.client);
  const supportsCalendar = useCalendarStore((s) => s.supportsCalendar);
  const calendarEnabled = usePolicyStore((s) => s.isFeatureEnabled("calendarEnabled"));
  const contactsEnabled = usePolicyStore((s) => s.isFeatureEnabled("contactsEnabled"));
  const tasksAllowed = usePolicyStore((s) => s.isFeatureEnabled("calendarTasksEnabled"));
  const tasksEnabled = useSettingsStore((s) => s.enableCalendarTasks);
  // Simple mode hides the apps' panels (app/accessibility.css): no button for them either.
  const simpleMode = useSettingsStore((s) => s.simpleMode);
  const [panel, setPanel] = usePersistedState<StoredPanel>(PANEL_KEY, { view: "today", shown: "shut" }, PANEL_FORMAT);
  // Without its panel: in the Pro shell the strip stays, Mountain View has it anyway.
  const withoutPanel = (now: StoredPanel): StoredPanel => ({ view: now.view, shown: pro ? "strip" : "shut" });
  const close = () => { setPanel(withoutPanel); keepFocus(appIcon(panel.view)); };
  const closeOnPanel = pro ? undefined : close;
  // Not out of a field with something typed in it, or a menu that is open in the panel.
  const closeOnEscape = (event: React.KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || (event.target as HTMLInputElement).value) return;
    event.preventDefault();
    close();
  };
  // Plugins' panels (the side-panel slot), their buttons below the apps'.
  // A plugin's panel opening (a click, or the plugin's openPanel) shuts the app's, and the other way round.
  const plugins = usePluginSidePanel(() => setPanel(withoutPanel));
  // One width for the apps' and the plugins' panels: they open in the same place.
  const { width, handle } = useSidePanelWidth();
  const pluginOpen = plugins.entries.find((e) => e.pluginId === plugins.open) ?? null;
  const closePlugin = () => {
    if (pluginOpen) keepFocus(pluginIcon(pluginOpen.pluginId));
    plugins.choose(null);
    if (pro) setPanel(withoutPanel);
  };
  const openApp = (view: MvSidePanelId) => {
    plugins.choose(null);
    setPanel({ view, shown: "open" });
  };
  const openPlugin = (pluginId: string) => {
    setPanel(withoutPanel);
    plugins.choose(pluginId);
  };

  const showApps = !pluginsOnly && !(pro && simpleMode);
  const showCalendar = showApps && supportsCalendar && calendarEnabled;
  const showContacts = showApps && (client?.supportsContacts() ?? false) && contactsEnabled;
  const showTasks = showCalendar && tasksEnabled && tasksAllowed;

  const buttons: Array<{ id: MvSidePanelId; label: string; icon: typeof CalendarIcon }> = [
    ...(showCalendar ? [{ id: "today" as const, label: tCal("views.today"), icon: CalendarDot }] : []),
    ...(showCalendar ? [{ id: "calendar" as const, label: t("calendar"), icon: CalendarIcon }] : []),
    ...(showTasks ? [{ id: "tasks" as const, label: t("mv_tasks"), icon: ListCheck }] : []),
    ...(showContacts ? [{ id: "contacts" as const, label: t("contacts"), icon: Users }] : []),
  ];
  // A plugin's panel without a rail button (setSidePanel's rail: false) opens on its request only.
  const pluginButtons = plugins.entries.filter((e) => e.inRail);
  // A panel whose app went away (policy change, account switch) stays shut.
  const active = panel.shown === "open" && !pluginOpen && buttons.some((b) => b.id === panel.view) ? panel.view : null;
  const open = active !== null || pluginOpen !== null;
  const available = open || buttons.length > 0 || pluginButtons.length > 0;

  const hasButtons = buttons.length + pluginButtons.length > 0;
  const railShown = hasButtons && (!pro || open || panel.shown === "strip" || panel.shown === "open" || (panel.shown === "shut" && pluginButtons.length > 0));

  const next = buttons.find((b) => b.id === panel.view) ?? buttons[0];
  const showView = () => { if (next) openApp(next.id); else setPanel({ view: panel.view, shown: "strip" }); };
  // Mountain View has its strip always: there it opens and closes the panel alone.
  const togglePanel = () => {
    if (pluginOpen) closePlugin();
    else if (active) close();
    else if (next) openApp(next.id);
    else if (pluginButtons.length > 0) openPlugin(pluginButtons[0].pluginId);
  };
  const toggleStrip = () => {
    if (open || railShown) {
      setPanel({ view: panel.view, shown: "hidden", back: pluginOpen ? `${BACK_TO_PLUGIN}${pluginOpen.pluginId}` : active ? BACK_TO_VIEW : BACK_TO_STRIP });
      if (pluginOpen) plugins.choose(null);
      keepFocus();
      return;
    }
    const back = panel.shown === "hidden" ? panel.back ?? BACK_TO_VIEW : BACK_TO_VIEW;
    const plugin = back.startsWith(BACK_TO_PLUGIN) ? plugins.entries.find((e) => e.pluginId === back.slice(BACK_TO_PLUGIN.length)) : undefined;
    if (plugin) openPlugin(plugin.pluginId);
    else if (back === BACK_TO_VIEW) showView();
    else setPanel({ view: panel.view, shown: "strip" });
  };
  const toggle = pro ? toggleStrip : togglePanel;
  const latestToggle = useRef(toggle);
  useEffect(() => { latestToggle.current = toggle; });
  useEffect(() => (available ? onLayoutCommand("side-panel", () => latestToggle.current()) : undefined), [available]);
  const shown = open || (pro && railShown);
  const name = showCalendar ? tCal("views.today") : t("mv_side_panel");
  useEffect(() => {
    useSidePanelState.setState({ available, shown, name });
    return () => useSidePanelState.setState({ available: false, shown: false, name: "" });
  }, [available, shown, name]);
  // What the next page load's skeleton draws at the window's end.
  const drawnButtons = railShown ? buttons.length + pluginButtons.length : 0;
  useEffect(() => {
    if (pro && available) writeSideStripHint({ buttons: drawnButtons, panel: open });
  }, [pro, available, drawnButtons, open]);

  if (!available) return null;

  const panelProps = {
    "data-pane": "",
    "data-window-end-column": pro ? "" : undefined,
    className: pro
      ? "flex shrink-0 flex-col overflow-hidden border-s border-border bg-background"
      : "mb-4 me-2 flex shrink-0 flex-col overflow-hidden rounded-2xl bg-background",
    style: { width },
  };
  // In the Pro shell the strip is the rail's twin at the other side (components/layout/navigation-rail.tsx): as wide, its buttons as big, level with them.
  const buttonLook = pro ? "h-10 w-10 rounded-md hover:bg-pane-hover hover:text-foreground" : "h-10 w-10 rounded-full hover:bg-[var(--mv-nav-hover)]";
  const pressedLook = pro ? "bg-primary/10 text-primary hover:text-primary" : "bg-[var(--mv-nav-selected)]";

  return (
    <>
      {open && handle}
      {active && (
        <aside
          {...panelProps}
          data-simple-hide=""
          data-side-panel={active}
          data-mv-side-panel={active}
          aria-label={buttons.find((b) => b.id === active)?.label}
          onKeyDown={pro ? closeOnEscape : undefined}
        >
          {active === "today" && (
            <>
              <PanelHeader title={tCal("views.today")} href="/calendar" onClose={closeOnPanel} />
              <TodayView showTasks={showTasks} />
            </>
          )}
          {active === "calendar" && <CalendarPanel onClose={closeOnPanel} />}
          {active === "tasks" && <TasksPanel onClose={closeOnPanel} />}
          {active === "contacts" && <ContactsPanel onClose={closeOnPanel} />}
        </aside>
      )}
      {pluginOpen && (
        <aside
          {...panelProps}
          data-simple-hide={pro ? undefined : ""}
          data-side-panel="plugin"
          data-plugin-side-panel={pluginOpen.pluginId}
          aria-label={pluginOpen.title}
        >
          <PluginSidePanelBody entry={pluginOpen} focusRequest={plugins.focusRequest} onClose={closePlugin} closeInHead={!pro} />
        </aside>
      )}
      {railShown && <nav
        data-side-rail=""
        data-mv-side-rail={pro ? undefined : ""}
        data-window-end-column={pro ? "" : undefined}
        className={cn("flex shrink-0 flex-col items-center", pro ? "w-14 gap-1 bg-secondary pt-2 pb-3" : "w-14 gap-2 pt-3")}
        style={pro ? { borderInlineStart: "1px solid rgba(128, 128, 128, 0.3)" } : undefined}
        aria-label={t("mv_side_panel")}
      >
        {buttons.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            data-side-panel-button={id}
            onClick={() => (active === id ? close() : openApp(id))}
            className={cn("relative grid place-items-center transition-colors", pro ? "text-muted-foreground" : "text-[#1a73e8]", buttonLook, active === id && pressedLook)}
            title={label}
            aria-label={label}
            aria-pressed={active === id}
          >
            <Icon className={pro ? "h-[18px] w-[18px]" : "h-5 w-5"} />
          </button>
        ))}
        {pluginButtons.map((entry) => (
          <SidePanelButton
            key={entry.pluginId}
            entry={entry}
            pressed={pluginOpen?.pluginId === entry.pluginId}
            onClick={() => (pluginOpen?.pluginId === entry.pluginId ? closePlugin() : openPlugin(entry.pluginId))}
            className={buttonLook}
            pressedClassName={cn(pressedLook, "text-foreground")}
          />
        ))}
        {!pro && <div className="my-1 h-px w-5 bg-border" aria-hidden />}
      </nav>}
    </>
  );
}

/**
 * A panel's first line. In the Pro shell the button in the window's top row and the panel's own
 * icon in the strip close it, so it has no close of its own there.
 */
function PanelHeader({ title, subtitle, href, onClose, children }: {
  title: string;
  subtitle?: React.ReactNode;
  href: string;
  onClose?: () => void;
  children?: React.ReactNode;
}) {
  const t = useTranslations("sidebar");
  const tCommon = useTranslations("common");
  // Right under the window's own close, at the window's end: this one goes to the start.
  const [head, setHead] = useState<HTMLDivElement | null>(null);
  const closeFirst = useCloseBesideControls(head);
  const pro = !onClose;
  const button = cn(
    "grid h-9 w-9 shrink-0 place-items-center text-muted-foreground hover:bg-muted hover:text-foreground",
    pro ? "rounded-md" : "rounded-full",
  );
  const close = onClose && (
    <button
      type="button"
      onClick={onClose}
      data-button="ghost"
      data-button-size="icon-sm"
      className={button}
      title={tCommon("close")}
      aria-label={tCommon("close")}
    >
      <X className="h-[18px] w-[18px]" />
    </button>
  );
  return (
    <div
      ref={setHead}
      data-window-pane-head=""
      data-side-panel-head=""
      className={cn("flex gap-1", pro ? "box-content h-14 shrink-0 items-center border-b border-border ps-4 pe-2" : "items-start pt-4 pb-2", !pro && (closeFirst ? "ps-2 pe-4" : "px-4"))}
    >
      {closeFirst && close}
      <div className={cn("min-w-0 flex-1", pro && subtitle && "flex items-baseline gap-2")}>
        <div data-side-panel-title="" className={cn(pro ? "truncate text-sm font-semibold" : subtitle ? "text-2xs font-medium text-muted-foreground" : "text-[1.375rem] leading-7")}>{title}</div>
        {subtitle && <div data-side-panel-subtitle="" className={cn("text-sm", pro ? "truncate text-muted-foreground" : "font-medium text-primary")}>{subtitle}</div>}
      </div>
      {children}
      <Link
        href={href}
        onClick={(e) => openAppLink(e, href)}
        data-button="ghost"
        data-button-size="icon-sm"
        className={button}
        title={t("mv_open_full")}
        aria-label={t("mv_open_full")}
      >
        <ExternalLink className="h-[18px] w-[18px]" />
      </Link>
      {!closeFirst && close}
    </div>
  );
}

/** A day of the calendar on an hour grid, with a line at the current time. */
function CalendarPanel({ onClose }: { onClose?: () => void }) {
  const t = useTranslations("sidebar");
  const tCal = useTranslations("calendar");
  const timeFormat = useSettingsStore((s) => s.timeFormat);
  const { dateTime } = useDisplayDateFormatter();
  const [day, setDay] = useState(() => startOfDay(displayNow()));
  const now = useNow();
  const scrollRef = useRef<HTMLDivElement>(null);

  const accounts = usePanelAccounts();
  const { events: visible, failed, reload } = usePanelEvents(accounts, day, day);
  const colorOf = usePanelEventColor();
  const eventMenu = usePanelEventMenu();

  // Open on the working part of the day: an hour before now, or 8:00.
  useEffect(() => {
    const hour = isDisplayToday(day) ? Math.max(0, displayNow().getHours() - 1) : 8;
    if (scrollRef.current) scrollRef.current.scrollTop = hour * HOUR_PX;
  }, [day]);

  const timed = visible
    .map((e) => ({ e, b: getTimedEventBoundsForDay(e, day) }))
    .filter((x): x is { e: CalendarEvent; b: NonNullable<typeof x.b> } => x.b !== null);
  const allDay = visible.filter((e) => {
    if (!e.showWithoutTime) return false;
    const start = startOfDay(new Date(e.start));
    return start <= day && day < addDays(start, Math.max(1, Math.round(durationDays(e.duration))));
  });

  return (
    <>
      <PanelHeader title={t("calendar")} subtitle={dateTime(day, { weekday: "short", month: "short", day: "numeric" })} href="/calendar" onClose={onClose} />
      <div data-side-panel-bar="" className="flex items-center gap-1 px-3 pb-2">
        <button
          type="button"
          onClick={() => setDay(startOfDay(displayNow()))}
          data-button="outline"
          data-button-size="sm"
          className="h-9 rounded-full border border-border px-4 text-sm font-medium hover:bg-muted"
        >
          {tCal("views.today")}
        </button>
        <button type="button" data-button="ghost" data-button-size="icon-sm" onClick={() => setDay((d) => addDays(d, -1))} className="grid h-9 w-9 place-items-center rounded-full hover:bg-muted" aria-label={t("mv_previous_day")} title={t("mv_previous_day")}>
          <ChevronLeft className="h-5 w-5" />
        </button>
        <button type="button" data-button="ghost" data-button-size="icon-sm" onClick={() => setDay((d) => addDays(d, 1))} className="grid h-9 w-9 place-items-center rounded-full hover:bg-muted" aria-label={t("mv_next_day")} title={t("mv_next_day")}>
          <ChevronRight className="h-5 w-5" />
        </button>
      </div>
      {failed && (
        <p role="alert" className="flex items-center gap-2 px-4 pb-2 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1">{tCal("status.events_load_failed")}</span>
          <Button variant="ghost" size="sm" onClick={() => { void reload(); }}>{tCal("status.retry")}</Button>
        </p>
      )}
      {allDay.length > 0 && (
        <div className="space-y-1 border-b border-border px-3 pb-2">
          {allDay.map((e) => (
            <div key={e.id} {...eventMenu.event(e)} className="truncate rounded px-2 py-0.5 text-xs font-medium" style={{ backgroundColor: colorOf(e), color: readableTextOn(colorOf(e)) }}>
              {e.title || tCal("tasks.no_title")}
            </div>
          ))}
        </div>
      )}
      <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto" data-mv-day-grid="">
        <div className="relative" style={{ height: 24 * HOUR_PX }}>
          {Array.from({ length: 24 }, (_, h) => (
            <div key={h} className="absolute inset-x-0 flex" style={{ top: h * HOUR_PX }}>
              <span className="w-14 shrink-0 -translate-y-2 pe-2 text-end text-3xs text-muted-foreground">
                {h === 0 ? "" : dateTime(new Date(2000, 0, 1, h), { hour: "numeric", hour12: timeFormat === "12h" })}
              </span>
              <span className="flex-1 border-t border-border" />
            </div>
          ))}
          {timed.map(({ e, b }) => (
            <div
              key={e.id}
              data-mv-panel-event=""
              {...eventMenu.event(e)}
              className="absolute end-2 overflow-hidden rounded px-1.5 py-0.5 text-xs leading-tight"
              style={{
                top: (b.startMinutes / 60) * HOUR_PX,
                height: Math.max(18, ((b.endMinutes - b.startMinutes) / 60) * HOUR_PX - 2),
                insetInlineStart: 56,
                backgroundColor: colorOf(e),
                color: readableTextOn(colorOf(e)),
              }}
              title={e.title}
            >
              <div className="truncate font-medium">{e.title || tCal("tasks.no_title")}</div>
            </div>
          ))}
          {isSameDay(day, now) && (
            <div
              className="pointer-events-none absolute end-0 h-0.5 bg-red-500"
              style={{ top: ((now.getHours() * 60 + now.getMinutes()) / 60) * HOUR_PX, insetInlineStart: 56 }}
              aria-hidden
            />
          )}
        </div>
        {!failed && timed.length === 0 && allDay.length === 0 && (
          <p className="sr-only">{tCal("events.no_events")}</p>
        )}
        {eventMenu.menu}
      </div>
    </>
  );
}

/** Whole days in an ISO-8601 duration such as "P1D" or "P2DT0H". */
function durationDays(duration: string | undefined): number {
  if (!duration) return 1;
  const m = /P(?:(\d+)W)?(?:(\d+)D)?/.exec(duration);
  if (!m) return 1;
  return (Number(m[1] ?? 0) * 7) + Number(m[2] ?? 0) || 1;
}

/** The task list: what is still open, a box to tick it off, and a line to add one. */
function TasksPanel({ onClose }: { onClose?: () => void }) {
  const t = useTranslations("sidebar");
  const tCal = useTranslations("calendar");
  const client = useAuthStore((s) => s.client);
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const calendars = useCalendarStore((s) => s.calendars);
  const isSubscriptionCalendar = useCalendarStore((s) => s.isSubscriptionCalendar);
  const fetchCalendars = useCalendarStore((s) => s.fetchCalendars);
  const tasks = useTaskStore((s) => s.tasks);
  const createTask = useTaskStore((s) => s.createTask);
  const { tasks: tasksApp } = useBuiltInAppsShown();
  const describeError = useCalendarErrorMessage();
  const [draft, setDraft] = useState("");

  useEffect(() => {
    if (client && calendars.length === 0) void fetchCalendars(client);
  }, [client, calendars.length, fetchCalendars]);

  const taskTargetLists = useMemo(
    () => taskTargets(calendars, isSubscriptionCalendar, { holdingTasks: tasks.flatMap((t) => Object.keys(t.calendarIds ?? {})) }),
    [calendars, isSubscriptionCalendar, tasks],
  );
  const taskCalendar = useMemo(
    () => defaultTaskList(taskTargetLists, activeAccountId, isSubscriptionCalendar),
    [taskTargetLists, activeAccountId, isSubscriptionCalendar],
  );

  return (
    <>
      <PanelHeader title={t("mv_tasks")} href="/calendar" onClose={onClose} />
      {client && taskTargetLists.length > 0 && (
        <form
          data-side-panel-bar=""
          className="px-4 pb-2"
          onSubmit={async (e) => {
            e.preventDefault();
            const title = draft.trim();
            if (!title) return;
            if (!taskCalendar) {
              const opened = await openPanelNewTask(title, tasksApp);
              if (opened) setDraft("");
              else toast.error(tCal("status.tasks_load_failed"));
              return;
            }
            setDraft("");
            const created = await createTask(client, { "@type": "Task", title, progress: "needs-action", calendarIds: { [taskCalendar.id]: true } })
              .catch((error: unknown) => {
                toast.error(describeError(error, tCal("notifications.task_save_error")));
                return null;
              });
            // null: it failed, or a plugin stopped it. Give the user their text
            // back, before whatever they typed meanwhile.
            if (!created) setDraft((typed) => [title, typed.trim()].filter(Boolean).join(" "));
          }}
        >
          <label data-side-panel-add="" className="flex items-center gap-3 rounded-full px-1 py-1.5 text-sm text-primary hover:bg-muted/60">
            <Plus className="h-5 w-5 shrink-0" />
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={tCal("tasks.create")}
              className="min-w-0 flex-1 bg-transparent text-foreground placeholder:text-primary focus:outline-none"
            />
          </label>
        </form>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <PanelTaskRows />
      </div>
    </>
  );
}

/** A new message to `email`, by the mail page, or once that has loaded in its tab. */
function writeTo(email: string): void {
  if (!email || requestComposeTo(email, mentionHref(email))) return;
  savePendingMailto({ to: [soleRecipient(email)], cc: [], bcc: [], subject: "", body: "", inApp: true });
  navigateInApp("/");
}

/** The address book, searchable; a contact opens a new message to them. */
function ContactsPanel({ onClose }: { onClose?: () => void }) {
  const t = useTranslations("sidebar");
  const tContacts = useTranslations("contacts");
  const client = useAuthStore((s) => s.client);
  const contacts = useContactStore((s) => s.contacts);
  const fetchContacts = useContactStore((s) => s.fetchContacts);
  const { person, menu: addressMenu } = useAddressMenu();
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (client && contacts.length === 0) void fetchContacts(client);
  }, [client, contacts.length, fetchContacts]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return contacts
      .filter((c) => c.kind !== "group")
      .map((c) => ({ c, name: getContactDisplayName(c), email: getContactPrimaryEmail(c) }))
      .filter((r) => r.name || r.email)
      .filter((r) => !q || r.name.toLowerCase().includes(q) || r.email.toLowerCase().includes(q))
      .sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email));
  }, [contacts, query]);

  return (
    <>
      <PanelHeader title={t("contacts")} href="/contacts" onClose={onClose}>
        <button
          type="button"
          onClick={() => { setSearching(!searching); setQuery(""); }}
          data-button="ghost"
          data-button-size="icon-sm"
          className="grid h-9 w-9 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-label={tContacts("search_placeholder")}
          title={tContacts("search_placeholder")}
        >
          <Search className="h-[18px] w-[18px]" />
        </button>
      </PanelHeader>
      {searching && (
        <div data-side-panel-bar="" className="px-4 pb-2">
          <input
            aria-label={tContacts("search_placeholder")}
            autoFocus
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tContacts("search_placeholder")}
            className="h-9 w-full rounded-full bg-[var(--mv-search-bg)] px-4 text-sm focus:outline-none"
          />
        </div>
      )}
      <Link href="/contacts" data-side-panel-add="" onClick={(e) => openAppLink(e, "/contacts")} className="mx-4 mb-2 flex items-center gap-3 rounded-full py-1.5 text-sm font-medium text-primary hover:bg-muted/60">
        <Plus className="h-5 w-5" />
        {tContacts("create_new")}
      </Link>
      <div className="min-h-0 flex-1 overflow-y-auto pb-3">
        {rows.map(({ c, name, email }) => (
          <button
            key={c.id}
            type="button"
            disabled={!email}
            onClick={() => writeTo(email)}
            className="flex w-full items-center gap-3 px-4 py-2 text-start hover:bg-muted/50 disabled:cursor-default"
            title={email || undefined}
            data-mv-panel-contact=""
            {...(email ? person({ name, email }) : {})}
            data-side-panel-person=""
          >
            <Avatar name={name} email={email} size="md" className="h-9 w-9 shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{name || email}</span>
              {name && email && <span className="block truncate text-xs text-muted-foreground">{email}</span>}
            </span>
          </button>
        ))}
        {addressMenu}
      </div>
    </>
  );
}
