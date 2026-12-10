"use client";

import { useTranslations } from "next-intl";
import { Loader2, MoreVertical, X } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { ContextMenu, ContextMenuItem, MenuShortcut } from "@/components/ui/context-menu";
import { useContextMenu } from "@/hooks/use-context-menu";
import { cn } from "@/lib/utils";

type IconComponent = React.ComponentType<{ className?: string }>;

/** One thing that can be done with everything selected. */
export interface SelectionAction {
  key: string;
  label: string;
  icon: IconComponent;
  onClick: () => void;
  destructive?: boolean;
  disabled?: boolean;
  /** Running: a spinner in place of the icon, and no second click. */
  busy?: boolean;
  /** The key that does the same ("Del"), as tooltip and aria-keyshortcuts. */
  shortcut?: string;
  /** aria-keyshortcuts value when it differs from `shortcut` ("Delete"). */
  keyshortcuts?: string;
  testId?: string;
}

/**
 * One action as a row of the selection pane: icon and words, the width of the
 * pane. Plugins' actions for a selection are drawn with it too.
 */
export function SelectionPaneRow({ icon: Icon, label, onClick, destructive, disabled, busy, shortcut, keyshortcuts, testId, title }: Omit<SelectionAction, "key"> & { title?: string }) {
  return (
    // The wrapper takes the divider at the pane's text width; the button reaches a little
    // past it on both sides, so its hover colour frames the words.
    <div data-selection-row="">
    <Button
      type="button"
      variant="ghost"
      onClick={onClick}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      aria-keyshortcuts={keyshortcuts ?? shortcut}
      title={title ?? (shortcut ? `${label} (${shortcut})` : undefined)}
      data-testid={testId}
      className={cn(
        "w-[calc(100%+1rem)] -mx-2 h-10 pointer-coarse:h-12 justify-start gap-3 px-2 font-normal text-sm",
        destructive ? "text-destructive hover:bg-destructive/10 hover:text-destructive" : "text-foreground",
      )}
    >
      {busy ? <Loader2 className="size-4 shrink-0 animate-spin" /> : <Icon className="size-4 shrink-0" />}
      <span className="truncate">{label}</span>
    </Button>
    </div>
  );
}

export interface SelectionPaneProps {
  /** "2 contacts selected": the heading, and the section's name. */
  title: string;
  /** Who or what is selected, drawn small: avatars, file icons. */
  media?: React.ReactNode;
  /** A line under the title: the names, the size and folder. */
  subtitle?: React.ReactNode;
  /** The one thing most selections are for, as the primary button. */
  primary?: SelectionAction | null;
  /** The rest, as rows. */
  actions: SelectionAction[];
  /** Rows after the actions (plugins' actions). */
  extra?: React.ReactNode;
  /** Facts about what is selected, after the actions (a file's type, size, path). */
  details?: React.ReactNode;
  onClear: () => void;
  /** Narrow side pane: less space above. */
  compact?: boolean;
  testId?: string;
}

/**
 * The side pane while several items are selected, in Contacts and Files: what
 * is selected, the primary action, the other actions as labelled rows, and a
 * way out (Escape). The list keeps one checkbox per row; every action on the
 * selection is here.
 */
export function SelectionPane({ title, media, subtitle, primary, actions, extra, details, onClear, compact = false, testId }: SelectionPaneProps) {
  const t = useTranslations("email_list");
  const PrimaryIcon = primary?.icon;
  return (
    <div className="h-full overflow-y-auto">
      <section
        aria-label={title}
        className={cn("mx-auto w-full max-w-sm px-6 pb-8", compact ? "pt-6" : "pt-16")}
        data-testid={testId}
      >
        {media && <div className="mb-4" aria-hidden="true">{media}</div>}
        <h2 className="text-lg font-semibold text-foreground break-words">{title}</h2>
        {subtitle && <p className="mt-1 text-sm text-muted-foreground break-words" dir="auto" data-selection-subtitle="">{subtitle}</p>}
        {primary && PrimaryIcon && (
          <Button
            type="button"
            onClick={primary.onClick}
            disabled={primary.disabled || primary.busy}
            aria-busy={primary.busy || undefined}
            className="mt-5 max-w-full gap-2"
            data-testid={primary.testId}
          >
            {primary.busy ? <Loader2 className="size-4 shrink-0 animate-spin" /> : <PrimaryIcon className="size-4 shrink-0" />}
            <span className="truncate">{primary.label}</span>
          </Button>
        )}
        {(actions.length > 0 || extra) && (
          <div className={cn("divide-y divide-border", primary ? "mt-3" : "mt-5")} data-selection-actions="">
            {actions.map(({ key, ...action }) => <SelectionPaneRow key={key} {...action} />)}
            {extra}
          </div>
        )}
        {details && <div className="mt-6">{details}</div>}
        <div className="mt-4">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClear}
            className="-ms-3 gap-2 font-normal text-muted-foreground hover:text-foreground"
            aria-keyshortcuts="Escape"
            data-testid="selection-pane-clear"
          >
            {t("batch_actions.clear_selection")}
            <MenuShortcut keys="Esc" />
          </Button>
        </div>
      </section>
    </div>
  );
}

export interface SelectionBarProps {
  /** "2 selected". */
  count: string;
  primary?: SelectionAction | null;
  actions: SelectionAction[];
  /** Menu entries after the actions (plugins' actions, as menu items). */
  extraMenu?: (close: () => void) => React.ReactNode;
  onClear: () => void;
  className?: string;
  testId?: string;
}

/**
 * The selection pane's job on a phone, where there is no side pane: a bar at
 * the foot of the list with the count, the primary action and the rest in a
 * menu. Same actions, same order.
 */
export function SelectionBar({ count, primary, actions, extraMenu, onClear, className, testId }: SelectionBarProps) {
  const t = useTranslations("email_list");
  const tMore = useTranslations("email_viewer");
  const menu = useContextMenu<true>();
  const PrimaryIcon = primary?.icon;
  return (
    <div
      role="toolbar"
      aria-label={count}
      className={cn("flex items-center gap-1 border-t border-border bg-background px-2 py-1.5", className)}
      data-testid={testId}
    >
      <IconButton label={t("batch_actions.clear_selection")} size="icon-lg" onClick={onClear}>
        <X />
      </IconButton>
      <span className="min-w-0 flex-1 truncate text-sm font-medium tabular-nums" aria-live="polite">{count}</span>
      {primary && PrimaryIcon && (
        <Button
          type="button"
          onClick={primary.onClick}
          disabled={primary.disabled || primary.busy}
          aria-busy={primary.busy || undefined}
          className="h-11 min-w-0 shrink gap-2 px-4"
          data-testid={primary.testId}
        >
          {primary.busy ? <Loader2 className="size-4 shrink-0 animate-spin" /> : <PrimaryIcon className="size-4 shrink-0" />}
          <span className="truncate">{primary.label}</span>
        </Button>
      )}
      {(actions.length > 0 || extraMenu) && (
        <IconButton
          label={tMore("more_actions")}
          size="icon-lg"
          aria-haspopup="menu"
          aria-expanded={menu.contextMenu.isOpen}
          onClick={(e) => menu.openContextMenuFrom(e.currentTarget, true, "end")}
          data-testid="selection-bar-more"
        >
          <MoreVertical />
        </IconButton>
      )}
      <ContextMenu
        ref={menu.menuRef}
        isOpen={menu.contextMenu.isOpen}
        position={menu.contextMenu.position}
        onClose={menu.closeContextMenu}
        label={tMore("more_actions")}
      >
        {actions.map((action) => (
          <ContextMenuItem
            key={action.key}
            icon={action.icon}
            label={action.label}
            destructive={action.destructive}
            disabled={action.disabled || action.busy}
            testId={action.testId}
            onClick={() => { menu.closeContextMenu(); action.onClick(); }}
          />
        ))}
        {extraMenu?.(menu.closeContextMenu)}
      </ContextMenu>
    </div>
  );
}
