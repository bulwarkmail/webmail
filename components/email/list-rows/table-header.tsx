"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowDownToLine, ArrowLeft, ArrowLeftRight, ArrowRight, Calendar, ChevronDown, ChevronUp, Columns3, Database, Flag, Folder, Hash, Info, Mail, MailOpen, MessageSquare, MessagesSquare, Paperclip, RotateCcw, Send, ShieldAlert, Square, Star, Tag, Trash2, User, UserCircle, type AppIcon } from "@/components/icons";
import { ContextMenu, ContextMenuCheckItem, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { ToolbarButton } from "@/components/ui/toolbar";
import { useContextMenu } from "@/hooks/use-context-menu";
import { usePolicyStore } from "@/stores/policy-store";
import { useSettingsStore } from "@/stores/settings-store";
import { cn } from "@/lib/cn";
import { defaultDirection, type SortLevel } from "@/lib/message-list-order";
import {
  TABLE_COLUMN_IDS, clampColumnWidth, columnSort, gridOfColumns, isFillingColumn, isIconColumn, moveColumn, toggleColumn,
  type TableColumn, type TableColumnId,
} from "@/lib/table-columns";

export const COLUMN_ICONS: Partial<Record<TableColumnId, AppIcon>> = {
  select: Square, thread: MessagesSquare, star: Star, attachment: Paperclip, unread: Mail, junk: ShieldAlert, delete: Trash2,
};

/** Every column's icon, for the menu that picks them: the other rows of that menu have one too. */
const COLUMN_MENU_ICONS: Partial<Record<TableColumnId, AppIcon>> = {
  ...COLUMN_ICONS,
  subject: MessageSquare, correspondent: ArrowLeftRight, sender: User, recipient: Send, date: Calendar, received: ArrowDownToLine, status: Info,
  size: Database, tags: Tag, account: UserCircle, priority: Flag, unreadCount: MailOpen, total: Hash, folder: Folder,
};

/** Where the rows read their columns from: set on the list, so a width follows the pointer without drawing a row again. */
export const GRID_VAR = "--list-columns";

const DRAG_TYPE = "application/x-bulwark-column";

const saveColumns = (columns: TableColumn[]) => useSettingsStore.getState().updateSetting("tableColumns", columns);

/**
 * The titles above the list as a table. A click sorts, once more turns the order round;
 * the edge between two titles sets a width; a title dragged onto another goes there. The
 * menu (a right click, or the button at the end) says which columns show, and does the
 * same from the keyboard.
 */
export function TableHeader({ columns, order, sortable, onSort, threaded, onToggleThreads, listRef }: {
  columns: readonly TableColumn[];
  order: SortLevel[];
  /** What the server can sort by; an order the admin fixed has none. */
  sortable: (id: TableColumnId) => boolean;
  onSort: (level: SortLevel) => void;
  threaded: boolean;
  onToggleThreads: () => void;
  /** The list and this header: it carries GRID_VAR. */
  listRef: React.RefObject<HTMLElement | null>;
}) {
  const t = useTranslations("mail_list");
  const menu = useContextMenu<TableColumnId | null>();
  const locked = usePolicyStore((s) => s.isSettingLocked("listColumns"));
  const first = order[0] ?? { criterion: "receivedAt", direction: "desc" };
  const [target, setTarget] = useState<{ id: TableColumnId; edge: "before" | "after" } | null>(null);
  const resize = useRef<{ id: TableColumnId; from: number; width: number; now: TableColumn[]; rtl: boolean } | null>(null);
  // The order is by receiving: the date shows it, and the received column where there is no date.
  const sortedId = columns.find(({ id }) => columnSort(id) === first.criterion)?.id;

  const sort = (id: TableColumnId) => {
    const criterion = columnSort(id);
    if (!criterion) return;
    const direction = first.criterion === criterion ? (first.direction === "asc" ? "desc" : "asc") : defaultDirection(criterion);
    onSort({ criterion, direction });
  };
  const show = (now: TableColumn[]) => listRef.current?.style.setProperty(GRID_VAR, gridOfColumns(now));
  const startResize = (e: React.PointerEvent<HTMLElement>, id: TableColumnId) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const cell = e.currentTarget.parentElement!;
    resize.current = { id, from: e.clientX, width: cell.getBoundingClientRect().width, now: [...columns], rtl: getComputedStyle(cell).direction === "rtl" };
  };
  const moveResize = (e: React.PointerEvent) => {
    const drag = resize.current;
    if (!drag) return;
    const width = clampColumnWidth(drag.width + (e.clientX - drag.from) * (drag.rtl ? -1 : 1));
    drag.now = columns.map((column) => (column.id === drag.id ? { ...column, width } : column));
    show(drag.now);
  };
  const endResize = () => {
    if (resize.current) saveColumns(resize.current.now);
    resize.current = null;
  };

  const chosen = menu.contextMenu.data ?? null;
  const at = columns.findIndex(({ id }) => id === chosen);
  const step = (by: 1 | -1) => {
    menu.closeContextMenu();
    if (chosen && columns[at + by]) saveColumns(moveColumn(columns, chosen, columns[at + by].id, by > 0 ? "after" : "before"));
  };

  return (
    <div role="toolbar" aria-label={t("columns")} data-table-header="" className="relative shrink-0 border-b border-border bg-muted/40 text-xs font-medium text-muted-foreground" onContextMenu={(e) => menu.openContextMenu(e, null)}>
      {/* The rows sit in a scroller: its bar's room is kept here too, so each title stands over its column. */}
      <div className="grid overflow-x-hidden overflow-y-hidden px-1 [scrollbar-gutter:stable]" style={{ gridTemplateColumns: `var(${GRID_VAR})` }}>
        {columns.map(({ id }) => {
          const Icon = COLUMN_ICONS[id];
          const sorted = id === sortedId ? first.direction : undefined;
          const canSort = sortable(id) && columnSort(id) !== undefined;
          const name = t(`column.${id}`);
          const Arrow = sorted === "asc" ? ChevronUp : ChevronDown;
          return (
            <div
              key={id}
              data-column={id}
              data-sorted={sorted}
              data-drop={target?.id === id ? target.edge : undefined}
              className={cn(
                "relative flex min-w-0 items-center",
                target?.id === id && "before:absolute before:inset-y-0 before:w-0.5 before:bg-primary",
                target?.id === id && (target.edge === "before" ? "before:start-0" : "before:end-0"),
              )}
              draggable={!locked}
              onDragStart={(e) => {
                e.dataTransfer.setData(DRAG_TYPE, id);
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
                e.preventDefault();
                const box = e.currentTarget.getBoundingClientRect();
                const late = e.clientX > box.left + box.width / 2;
                setTarget({ id, edge: late !== (getComputedStyle(e.currentTarget).direction === "rtl") ? "after" : "before" });
              }}
              onDragLeave={() => setTarget(null)}
              onDrop={(e) => {
                const dragged = e.dataTransfer.getData(DRAG_TYPE) as TableColumnId;
                if (!dragged || !target) return;
                e.preventDefault();
                saveColumns(moveColumn(columns, dragged, id, target.edge));
                setTarget(null);
              }}
              onDragEnd={() => setTarget(null)}
              onContextMenu={(e) => { e.stopPropagation(); menu.openContextMenu(e, id); }}
            >
              <button
                type="button"
                title={name}
                aria-label={sorted ? t(`sorted.${sorted}`, { column: name }) : name}
                aria-pressed={id === "thread" ? threaded : undefined}
                aria-disabled={!canSort && id !== "thread" ? true : undefined}
                onClick={() => (id === "thread" ? onToggleThreads() : canSort && sort(id))}
                className={cn(
                  "flex h-full min-w-0 flex-1 items-center gap-1 py-1.5 outline-offset-[-2px]",
                  isIconColumn(id) ? "justify-center px-0" : "px-1.5",
                  (canSort || id === "thread") && "hover:text-foreground",
                  sorted && "text-foreground",
                )}
              >
                {Icon ? <Icon className="h-3.5 w-3.5 shrink-0" /> : <span className="truncate">{name}</span>}
                {sorted && !Icon && <Arrow className="h-3 w-3 shrink-0" />}
              </button>
              {!isIconColumn(id) && !isFillingColumn(columns, id) && !locked && (
                <span
                  data-column-resize=""
                  aria-hidden="true"
                  // The last one's edge is under the column picker: its handle is beside that.
                  className={cn("absolute inset-y-0 z-10 w-2 cursor-col-resize touch-none after:absolute after:inset-y-1.5 after:start-1 after:w-px after:bg-border", id === columns.at(-1)?.id ? "end-4" : "-end-1")}
                  draggable
                  onDragStart={(e) => { e.preventDefault(); e.stopPropagation(); }}
                  onPointerDown={(e) => startResize(e, id)}
                  onPointerMove={moveResize}
                  onPointerUp={endResize}
                  onPointerCancel={endResize}
                  onDoubleClick={() => saveColumns(columns.map((column) => (column.id === id ? { id } : column)))}
                />
              )}
            </div>
          );
        })}
      </div>
      <ToolbarButton
        label={t("choose_columns")}
        data-column-picker=""
        aria-haspopup="menu"
        aria-expanded={menu.contextMenu.isOpen}
        disabled={locked}
        className="absolute inset-y-0 end-0 h-auto w-6 rounded-none bg-inherit"
        onClick={(e) => menu.openContextMenuFrom(e.currentTarget, null, "end")}
      >
        <Columns3 className="h-3.5 w-3.5" />
      </ToolbarButton>
      <ContextMenu ref={menu.menuRef} isOpen={menu.contextMenu.isOpen && !locked} position={menu.contextMenu.position} onClose={menu.closeContextMenu} label={t("choose_columns")}>
        {chosen && (
          <>
            <ContextMenuItem icon={ArrowLeft} label={t("move_earlier")} disabled={at <= 0} onClick={() => step(-1)} />
            <ContextMenuItem icon={ArrowRight} label={t("move_later")} disabled={at < 0 || at >= columns.length - 1} onClick={() => step(1)} />
            <ContextMenuSeparator />
          </>
        )}
        {TABLE_COLUMN_IDS.map((id) => (
          <ContextMenuCheckItem
            key={id}
            icon={COLUMN_MENU_ICONS[id]}
            label={t(`column.${id}`)}
            checked={columns.some((column) => column.id === id)}
            onClick={() => saveColumns(toggleColumn(columns, id))}
          />
        ))}
        <ContextMenuSeparator />
        <ContextMenuItem icon={RotateCcw} label={t("reset_columns")} onClick={() => { menu.closeContextMenu(); useSettingsStore.getState().resetSettings(["tableColumns"]); }} />
      </ContextMenu>
    </div>
  );
}

/** The grid of `columns`, for the element that holds the header and the rows. */
export const gridStyle = (columns: readonly TableColumn[]): React.CSSProperties => ({ [GRID_VAR]: gridOfColumns(columns) }) as React.CSSProperties;
