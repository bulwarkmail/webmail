"use client";

import { useMemo, useEffect, useState, memo } from "react";
import { useTranslations } from "next-intl";
import { useDisplayDateFormatter } from "@/hooks/use-display-date-formatter";
import { format } from "date-fns";
import { cn } from "@/lib/cn";
import { useSettingsStore } from "@/stores/settings-store";
import { EventCard, eventFillClass, eventFillStyle } from "./event-card";
import { QuickEventInput } from "./quick-event-input";
import { HiddenEventsIndicator } from "./display-hours-controls";
import {
  formatSnapTime,
  getPrimaryCalendarId,
  layoutOverlappingEvents,
  pendingTimedMinutes,
  PENDING_LAYOUT_ID,
  timedEventHorizontalStyle,
  type TimedEventLayout,
} from "@/lib/calendar-utils";
import { clipToDisplayHours, partitionByDisplayHours } from "@/lib/calendar-display-range";
import { displayNow, isDisplayToday } from "@/lib/timezone";
import type { CalendarEvent, Calendar } from "@/lib/jmap/types";
import type { useDisplayHours } from "@/hooks/use-display-hours";
import type { useTimeGridFocus } from "@/hooks/use-time-grid-focus";
import { useTimeGridInteractions, slotMinuteAt } from "@/hooks/use-time-grid-interactions";
import { dayKey } from "@/lib/calendar-scroll-window";
import { useCalendarErrorMessage } from "@/hooks/use-calendar-error-message";
import { useCvdColor } from "@/hooks/use-cvd-color";
import { useStableHandlers } from "@/hooks/use-stable-handlers";
import { shallow } from "zustand/shallow";
import type { TimeGridProps, useGridDays } from "@/components/calendar/use-grid-days";

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const EMPTY_EVENTS: CalendarEvent[] = [];

type GridHours = Pick<ReturnType<typeof useDisplayHours>, "hours" | "hourHeight" | "revealMinutes">;
type SlotProps = ReturnType<typeof useTimeGridFocus>["slotProps"];

interface BodyProps extends GridHours {
  view: "day" | "week";
  grid: TimeGridProps;
  days: Date[];
  /** One day column's width in pixels: a wide one keeps a free strip beside its events (#2011). */
  colWidth: number;
  columnsStyle: React.CSSProperties;
  gutterClass: string;
  slotProps: SlotProps;
  isInView: (key: string) => boolean;
  calendarMap: Map<string, Calendar>;
  eventsByDay: ReturnType<typeof useGridDays>["eventsByDay"];
}

function useColumnInteractions({ grid, hours, hourHeight }: BodyProps) {
  const {
    calendars, onCreateAtTime, currentUserEmails, isMobile, onMoveEvent,
    onSelectEvent, onHoverEvent, onHoverLeave, onContextMenuEvent, onContextMenuEmpty, onReplyEvent,
  } = grid;
  const t = useTranslations("calendar");
  const describeError = useCalendarErrorMessage();
  const {
    dragCreate, handleGridPointerDown, handleGridPointerMove, handleGridPointerUp, handleGridPointerCancel,
    resizeVisual, handleResizePointerDown, handleResizePointerMove, handleResizePointerUp,
    quickCreate, handleSlotClick, handleSlotDoubleClick, handleQuickCreateSubmit, handleQuickCreateCancel,
    dropTarget, handleColumnDragOver, handleColumnDragLeave, handleColumnDrop,
  } = useTimeGridInteractions({
    hourHeight,
    gridStartMinutes: hours.startMinutes,
    gridEndMinutes: hours.endMinutes,
    calendars,
    onCreateRange: onCreateAtTime,
    errorMessages: {
      resize: t("notifications.event_resize_error"),
      move: t("notifications.event_move_error"),
      created: t("notifications.event_created"),
      error: t("notifications.event_error"),
    },
    describeError,
    currentUserEmails,
    isMobile,
    onMoveEvent,
  });
  const handlers = useStableHandlers({
    handleGridPointerDown, handleGridPointerMove, handleGridPointerUp, handleGridPointerCancel,
    handleResizePointerDown, handleResizePointerMove, handleResizePointerUp,
    handleSlotClick, handleSlotDoubleClick, handleQuickCreateSubmit, handleQuickCreateCancel,
    handleColumnDragOver, handleColumnDragLeave, handleColumnDrop,
    onSelectEvent, onHoverEvent, onHoverLeave, onContextMenuEvent, onContextMenuEmpty, onReplyEvent,
  });
  return { handlers, dragCreate, dropTarget, quickCreate, resizeVisual };
}

function useNowMinutes() {
  const [nowMinutes, setNowMinutes] = useState(() => {
    const now = displayNow();
    return now.getHours() * 60 + now.getMinutes();
  });
  useEffect(() => {
    const interval = setInterval(() => {
      const now = displayNow();
      setNowMinutes(now.getHours() * 60 + now.getMinutes());
    }, 60000);
    return () => clearInterval(interval);
  }, []);
  return nowMinutes;
}

function useHourLabel(timeFormat: "12h" | "24h") {
  const intlFormatter = useDisplayDateFormatter();
  return (h: number): string => {
    if (timeFormat === "12h") {
      const d = new Date(2000, 0, 1, h);
      return intlFormatter.dateTime(d, { hour: "numeric", minute: "2-digit", hour12: true });
    }
    return format(new Date(2000, 0, 1, h), "HH:mm");
  };
}

interface TimeGridLayout extends Omit<BodyProps, "grid" | "view"> {
  rootRef: React.RefObject<HTMLDivElement | null>;
  headerRef: React.RefObject<HTMLDivElement | null>;
  stripWidth: number;
  fitsPane?: boolean;
  startSentinelRef: React.RefObject<HTMLDivElement | null>;
  endSentinelRef: React.RefObject<HTMLDivElement | null>;
  handleStripScroll: () => void;
}

// One scroll container for both axes (#759). A nested vertical scroller
// would capture the hour gutter's stickiness. Each header or all-day row
// has one cell per day, so events are read under their date (SR-14).
export function TimeGrid({ view, grid, layout, label, children }: {
  view: BodyProps["view"];
  grid: TimeGridProps;
  layout: TimeGridLayout;
  label: string;
  children: React.ReactNode;
}) {
  const { rootRef, headerRef, handleStripScroll, stripWidth, fitsPane, startSentinelRef, endSentinelRef } = layout;
  return (
    <div
      ref={rootRef}
      className="flex min-h-0 min-w-0 flex-col flex-1 overflow-auto [overflow-anchor:none] max-md:pb-20"
      style={fitsPane ? { overflowX: "hidden" } : undefined}
      onScroll={handleStripScroll}
      role="grid"
      aria-label={label}
    >
      <div className="relative flex flex-col" style={{ width: stripWidth, minWidth: stripWidth }}>
        <div ref={startSentinelRef} data-testid={view + "-start-sentinel"} className="absolute inset-y-0 start-0 w-px pointer-events-none" />
        <div ref={endSentinelRef} data-testid={view + "-end-sentinel"} className="absolute inset-y-0 end-0 w-px pointer-events-none" />
        <div ref={headerRef} className={view === "day"
          ? "sticky top-0 z-50 border-b border-border bg-background"
          : "sticky top-0 z-50 bg-background"}>
          {children}
        </div>
        <TimeGridBody view={view} grid={grid} {...layout} />
      </div>
    </div>
  );
}

function TimeGridBody(props: BodyProps) {
  const { grid, days, view, hours, hourHeight, columnsStyle, gutterClass, isInView, eventsByDay } = props;
  const { timeFormat = "24h", isMobile, pendingPreview, selectedEventId } = grid;
  const { handlers, dragCreate, dropTarget, quickCreate, resizeVisual } = useColumnInteractions(props);
  const nowMinutes = useNowMinutes();
  const formatHour = useHourLabel(timeFormat);
  const firstHour = hours.startMinutes / 60;
  const visibleHours = useMemo(() => HOURS.slice(firstHour, hours.endMinutes / 60), [firstHour, hours.endMinutes]);
  const gridHeight = visibleHours.length * hourHeight;
  const pendingKey = pendingPreview && !pendingPreview.allDay ? dayKey(pendingPreview.start) : null;

  return (
    <div>
      <div className="flex relative" style={{ height: gridHeight }} role="row">
        <div role="gridcell" className={gutterClass}>
          {visibleHours.map((h) => (
            <div
              key={h}
              className="relative text-muted-foreground text-end pe-2"
              style={{ height: hourHeight }}
            >
              {/* Midnight goes unlabelled; a later first hour is labelled
                  inside its row, where the header cannot cover it. */}
              {(h > firstHour || firstHour > 0) && (
                <span aria-hidden="true" className={cn(
                  "absolute end-2 leading-none",
                  h > firstHour ? "top-0 -translate-y-1/2" : "top-1",
                  view === "day"
                    ? isMobile ? "text-[0.625rem]" : "text-xs"
                    : isMobile ? "text-[0.5625rem]" : "text-[0.625rem]",
                )}>
                  {formatHour(h)}
                </span>
              )}
            </div>
          ))}
        </div>

        <div className={view === "day" ? "relative grid" : "border-s border-border relative grid"} style={columnsStyle}>
          {days.map((day) => {
            const key = dayKey(day);
            const events = eventsByDay.get(key)?.timed ?? EMPTY_EVENTS;
            return (
              <TimeGridColumn
                key={key} day={day} events={events} view={view} handlers={handlers} colWidth={props.colWidth}
                hours={hours} hourHeight={hourHeight} visibleHours={visibleHours} gridHeight={gridHeight}
                slotProps={props.slotProps} revealMinutes={props.revealMinutes} tabbable={isInView(key)}
                calendarMap={props.calendarMap} currentUserEmails={grid.currentUserEmails}
                timeFormat={timeFormat} isMobile={isMobile} canEditEvent={grid.canEditEvent}
                selectedEventId={events.some((e) => e.id === selectedEventId) ? selectedEventId : null}
                nowMinutes={isDisplayToday(day) ? nowMinutes : null}
                pendingPreview={pendingKey === key ? pendingPreview : null}
                quickCreate={quickCreate?.dayKey === key ? quickCreate : null}
                dragCreate={dragCreate?.dayKey === key ? dragCreate : null}
                dropTarget={dropTarget?.dayKey === key ? dropTarget : null}
                resizeVisual={resizeVisual && events.some((e) => e.id === resizeVisual.eventId) ? resizeVisual : null}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}

interface ColumnProps extends GridHours, ReturnType<typeof useColumnInteractions>,
  Pick<TimeGridProps, "currentUserEmails" | "canEditEvent" | "selectedEventId" | "isMobile" | "pendingPreview"> {
  day: Date;
  view: "day" | "week";
  colWidth: number;
  events: CalendarEvent[];
  visibleHours: number[];
  gridHeight: number;
  timeFormat: "12h" | "24h";
  tabbable: boolean;
  slotProps: SlotProps;
  calendarMap: Map<string, Calendar>;
  nowMinutes: number | null;
}

// Buckets are rebuilt when any event changes. Compare the events in this
// column by identity so an edit elsewhere leaves its slots and cards alone.
const TimeGridColumn = memo(function TimeGridColumn(props: ColumnProps) {
  const { day, hours, view, handlers, events, pendingPreview, revealMinutes, tabbable } = props;
  const { handleGridPointerDown, handleGridPointerMove, handleGridPointerUp, handleGridPointerCancel,
    handleColumnDragOver, handleColumnDragLeave, handleColumnDrop } = handlers;
  const key = dayKey(day);
  const dayLayout = useMemo(() => partitionByDisplayHours(events, day, hours), [events, day, hours]);
  // Typing the preview title leaves the overlap layout alone.
  const start = pendingPreview?.start.getTime();
  const end = pendingPreview?.end.getTime();
  const layouts = useMemo(() => {
    const bounds = start != null && end != null
      ? pendingTimedMinutes({ start: new Date(start), end: new Date(end) }, day)
      : null;
    return layoutOverlappingEvents(dayLayout.visible, day, bounds ?? undefined);
  }, [dayLayout, day, start, end]);

  return (
    <div
      className={view === "day" ? "relative border-s border-border" : "relative border-e border-border last:border-e-0"}
      role="gridcell"
      data-time-column={key}
      onPointerDown={(e) => handleGridPointerDown(e, key, day)}
      onPointerMove={handleGridPointerMove}
      onPointerUp={handleGridPointerUp}
      onPointerCancel={handleGridPointerCancel}
      onDragOver={(e) => handleColumnDragOver(e, key)}
      onDragLeave={handleColumnDragLeave}
      onDrop={(e) => handleColumnDrop(e, day)}
    >
      {dayLayout.before > 0 && (
        <HiddenEventsIndicator
          count={dayLayout.before}
          direction="before"
          onReveal={() => revealMinutes(dayLayout.firstBeforeMinutes ?? 0)}
          tabbable={tabbable}
        />
      )}
      {dayLayout.after > 0 && (
        <HiddenEventsIndicator
          count={dayLayout.after}
          direction="after"
          onReveal={() => revealMinutes(dayLayout.firstAfterMinutes ?? hours.endMinutes)}
          tabbable={tabbable}
        />
      )}

      {layouts.map((layout) => layout.event.id === PENDING_LAYOUT_ID ? null : (
        <TimedCard key={layout.event.id} layout={layout} columnProps={props} />
      ))}
      <TimeSlots {...props} />
      <DragOverlay {...props} />
      {pendingPreview && <PendingCard columnProps={props} layout={layouts.find((l) => l.event.id === PENDING_LAYOUT_ID)} />}
    </div>
  );
}, ({ events: a, ...left }, { events: b, ...right }) => shallow(a, b) && shallow(left, right));

function TimedCard({ layout, columnProps }: { layout: TimedEventLayout; columnProps: ColumnProps }) {
  const { event: ev, column, totalColumns, startMinutes, endMinutes } = layout;
  const { view, colWidth, hours, hourHeight, gridHeight, resizeVisual, calendarMap, selectedEventId,
    currentUserEmails, canEditEvent, tabbable, handlers } = columnProps;
  const { handleResizePointerDown, handleResizePointerMove, handleResizePointerUp,
    onSelectEvent, onHoverEvent, onHoverLeave, onContextMenuEvent, onReplyEvent } = handlers;
  const durMin = Math.max(15, endMinutes - startMinutes);
  const clip = clipToDisplayHours(startMinutes, endMinutes, hours);
  const baseHeight = Math.max(view === "day" ? 24 : 20, (Math.max(15, clip.endMinutes - clip.startMinutes) / 60) * hourHeight);
  // Short events at the bottom edge stay inside the grid.
  const baseTop = Math.max(0, Math.min(
    ((clip.startMinutes - hours.startMinutes) / 60) * hourHeight,
    gridHeight - baseHeight,
  ));
  const isResizing = resizeVisual?.eventId === ev.id;
  const editable = canEditEvent?.(ev) ?? true;
  const top = isResizing ? resizeVisual!.topPx : baseTop;
  const height = isResizing ? resizeVisual!.heightPx : baseHeight;
  const calId = getPrimaryCalendarId(ev);

  return (
    <div
      className="absolute z-10 group/event"
      data-calendar-event
      style={{ top, height, ...timedEventHorizontalStyle(column, totalColumns, colWidth), paddingInline: view === "day" ? 2 : 1 }}
    >
      <EventCard
        event={ev}
        isSelected={ev.id === selectedEventId}
        calendar={calId ? calendarMap.get(calId) : undefined}
        variant="block"
        onClick={(rect) => onSelectEvent(ev, rect)}
        onMouseEnter={(rect) => onHoverEvent?.(ev, rect)}
        onMouseLeave={onHoverLeave}
        onContextMenu={onContextMenuEvent}
        onReply={onReplyEvent}
        currentUserEmails={currentUserEmails}
        tabbable={tabbable}
        draggable={editable}
        continuesBefore={clip.clippedStart}
        continuesAfter={clip.clippedEnd}
      />
      {/* An edge beyond the visible hours has nothing to grab. */}
      {editable && !clip.clippedStart && (
        <div
          data-resize-handle
          className="absolute top-0 inset-x-1 h-1 cursor-n-resize z-20 flex items-start justify-center opacity-0 group-hover/event:opacity-100 transition-opacity"
          aria-hidden="true"
          onPointerDown={(e) => handleResizePointerDown(ev.id, "top", startMinutes, durMin, e)}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerUp}
        >
          <div className="w-8 h-0.5 rounded-full bg-foreground/30" />
        </div>
      )}
      {editable && !clip.clippedEnd && (
        <div
          data-resize-handle
          className="absolute bottom-0 inset-x-1 h-1 cursor-s-resize z-20 flex items-end justify-center opacity-0 group-hover/event:opacity-100 transition-opacity"
          aria-hidden="true"
          onPointerDown={(e) => handleResizePointerDown(ev.id, "bottom", startMinutes, durMin, e)}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerUp}
        >
          <div className="w-8 h-0.5 rounded-full bg-foreground/30" />
        </div>
      )}
    </div>
  );
}

function TimeSlots({ day, timeFormat, visibleHours, slotProps, isMobile, handlers, hourHeight, nowMinutes, hours }: ColumnProps) {
  const intlFormatter = useDisplayDateFormatter();
  const formatHour = useHourLabel(timeFormat);
  const { handleSlotClick, handleSlotDoubleClick, onContextMenuEmpty } = handlers;
  // A slot is read out with its whole date: "Wednesday, October 28, 10:00".
  const slotDateLabel = intlFormatter.dateTime(day, { weekday: "long", month: "long", day: "numeric" });
  return (
    <>
      {/* An empty hour: Enter or a click creates an event there. */}
      {visibleHours.map((h) => (
        <div
          key={h}
          role="button"
          aria-label={`${slotDateLabel}, ${formatHour(h)}`}
          {...slotProps(day, h, !isMobile)}
          onClick={(e) => handleSlotClick(day, h, slotMinuteAt(e))}
          onDoubleClick={(e) => handleSlotDoubleClick(day, h, slotMinuteAt(e))}
          onContextMenu={onContextMenuEmpty ? (e) => onContextMenuEmpty(e, day, h, false) : undefined}
          className="relative border-b border-border/50 hover:bg-muted/30 cursor-pointer transition-colors outline-none focus-visible:after:absolute focus-visible:after:inset-0 focus-visible:after:z-[15] focus-visible:after:pointer-events-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-primary"
          style={{ height: hourHeight }}
        />
      ))}

      {nowMinutes !== null && nowMinutes >= hours.startMinutes && nowMinutes <= hours.endMinutes && (
        <div
          className="absolute left-0 right-0 z-20 pointer-events-none"
          style={{ top: ((nowMinutes - hours.startMinutes) / 60) * hourHeight }}
        >
          <div className="flex items-center -translate-y-1/2">
            <div className="w-3 h-3 rounded-full bg-destructive -ms-1.5 flex-shrink-0" />
            <div className="flex-1 h-0.5 bg-destructive" />
          </div>
        </div>
      )}
    </>
  );
}

function DragOverlay({ timeFormat, quickCreate, dragCreate, dropTarget, hours, hourHeight, handlers, view }: ColumnProps) {
  const { handleQuickCreateSubmit, handleQuickCreateCancel } = handlers;
  return (
    <>
      {quickCreate && (
        <QuickEventInput
          top={quickCreate.top}
          onSubmit={handleQuickCreateSubmit}
          onCancel={handleQuickCreateCancel}
        />
      )}

      {dragCreate && (
        <div
          data-drag-selection
          // Opaque and above the events (z-10), which showed through a see-through fill.
          className="absolute left-1 right-1 z-30 rounded-md pointer-events-none border-2 border-primary/60 border-dashed"
          style={{
            backgroundColor: "color-mix(in srgb, var(--color-primary) 15%, var(--color-background))",
            top: ((dragCreate.startMinutes - hours.startMinutes) / 60) * hourHeight,
            height: ((dragCreate.endMinutes - dragCreate.startMinutes) / 60) * hourHeight,
          }}
        >
          <div className="text-[0.625rem] font-medium text-primary px-1.5 py-0.5">
            <bdi dir="ltr">{formatSnapTime(dragCreate.startMinutes, timeFormat)} – {formatSnapTime(dragCreate.endMinutes, timeFormat)}</bdi>
          </div>
        </div>
      )}

      {dropTarget && dropTarget.durationMinutes !== undefined && (
        // The event itself where it will land, as the drag-create selection is drawn (pim-p3-2).
        <div
          data-drop-ghost
          className="absolute left-1 right-1 z-30 rounded-md pointer-events-none border-2 border-primary/60 border-dashed"
          style={{
            backgroundColor: "color-mix(in srgb, var(--color-primary) 15%, var(--color-background))",
            top: ((dropTarget.minutes - hours.startMinutes) / 60) * hourHeight,
            height: (dropTarget.durationMinutes / 60) * hourHeight,
          }}
        />
      )}

      {dropTarget && (
        <div
          className="absolute left-0 right-0 z-30 pointer-events-none"
          style={{ top: ((dropTarget.minutes - hours.startMinutes) / 60) * hourHeight }}
        >
          <div className="flex items-center">
            <div className={view === "day" ? "w-2.5 h-2.5 rounded-full bg-primary -ms-1" : "w-2 h-2 rounded-full bg-primary -ms-1"} />
            <div className="flex-1 h-0.5 bg-primary rounded-full" />
          </div>
          <div className="absolute -top-4 start-2 text-[0.625rem] font-medium text-primary bg-background/90 px-1 rounded shadow-sm">
            <bdi dir="ltr">{formatSnapTime(dropTarget.minutes, timeFormat)}{dropTarget.durationMinutes !== undefined && ` – ${formatSnapTime((dropTarget.minutes + dropTarget.durationMinutes) % 1440, timeFormat)}`}</bdi>
          </div>
        </div>
      )}
    </>
  );
}

function PendingCard({ columnProps, layout }: { columnProps: ColumnProps; layout?: TimedEventLayout }) {
  const { view, colWidth, hours, hourHeight, pendingPreview, calendarMap, timeFormat } = columnProps;
  const paint = useCvdColor();
  const tintedEvents = useSettingsStore((s) => s.calendarTintedEvents);
  if (!layout || !pendingPreview) return null;
  const { startMinutes: startMin, endMinutes: endMin, column, totalColumns } = layout;
  if (endMin <= hours.startMinutes || startMin >= hours.endMinutes) return null;
  const clip = clipToDisplayHours(startMin, endMin, hours);
  const cal = calendarMap.get(pendingPreview.calendarId);
  const color = paint(cal?.color || "#3b82f6");
  // Drawn like a saved event, in the column it will take, so the new
  // event shows where it will land while it is being created.
  return (
    <div
      className="absolute z-30 pointer-events-none"
      style={{
        top: ((clip.startMinutes - hours.startMinutes) / 60) * hourHeight,
        height: Math.max(view === "day" ? 24 : 20, ((clip.endMinutes - clip.startMinutes) / 60) * hourHeight),
        ...timedEventHorizontalStyle(column, totalColumns, colWidth),
        paddingInline: 2,
      }}
    >
      <div
        data-pending-preview
        className={cn("h-full rounded-xs overflow-hidden px-1.5 py-0.5 text-xs shadow-md", eventFillClass(tintedEvents, false))}
        style={eventFillStyle(color, { inactive: false, tinted: tintedEvents })}
      >
        <div className="font-medium truncate">
          {pendingPreview.title}
        </div>
        <div className="text-[0.65625rem] opacity-85 truncate">
          <bdi dir="ltr">{formatSnapTime(startMin, timeFormat)} – {formatSnapTime(endMin, timeFormat)}</bdi>
        </div>
      </div>
    </div>
  );
}
