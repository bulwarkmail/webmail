"use client";

import { useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { useTranslations } from "next-intl";
import { formatShortcutCombo } from "@/lib/shortcut-keys";
import { Button } from "@/components/ui/button";
import { ContextMenu, CONTEXT_MENU_ITEM_CLASS } from "@/components/ui/context-menu";
import { useContextMenu } from "@/hooks/use-context-menu";
import { Check, ChevronDown, iconForName, type AppIcon } from "@/components/icons";
import { actionIcon, foldedPluginActionKeys, PluginActions, usePluginActions, useRunPluginAction } from "@/components/plugins/plugin-actions";
import { cn } from "@/lib/cn";
import { useComposerBarLabels } from "./composer-bar-labels";
import type { ToolbarExtraAction } from "./rich-text-editor";

interface ComposerToolbarMenuProps {
  icon: AppIcon;
  label: string;
  /** Number of options that are switched on, shown as a badge on the button. */
  activeCount?: number;
  testId?: string;
  children: (close: () => void) => React.ReactNode;
}

/**
 * A labelled toolbar button that opens a menu (the ContextMenu, so it looks
 * and answers keys like every other menu, R6) from it. The label is always
 * the accessible name; it is only hidden visually on narrow screens.
 */
export function ComposerToolbarMenu({ icon: Icon, label, activeCount = 0, testId, children }: ComposerToolbarMenuProps) {
  const menu = useContextMenu<null>();
  const open = menu.contextMenu.isOpen;
  const close = menu.closeContextMenu;
  const bar = useComposerBarLabels();

  return (
    <div className="relative">
      <Button
        type="button"
        variant="ghost"
        // The press that would close an open menu as a click outside toggles it instead.
        onMouseDown={(e) => { if (open) e.stopPropagation(); }}
        onClick={(e) => {
          if (open) close();
          else menu.openContextMenuFrom(e.currentTarget, null, "start");
        }}
        // 44px on a phone, where 36px was hard to hit with a finger.
        className={cn("h-9 max-md:h-11 max-md:min-w-11 justify-center gap-1.5 px-2 sm:px-2.5", open && "bg-muted")}
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid={testId}
      >
        <Icon className="w-4 h-4" />
        {/* By the bar's width, not the window's: a composer pane on a wide
            screen has no room for the labels either (#1375). */}
        <span className={cn(bar.label, "text-sm")}>{label}</span>
        {activeCount > 0 && (
          <span className="min-w-4 h-4 rounded-full bg-primary px-1 text-[0.625rem] font-semibold leading-4 text-primary-foreground">
            {activeCount}
          </span>
        )}
        <ChevronDown className={cn(bar.chevron, "w-3.5 h-3.5 text-muted-foreground")} />
      </Button>
      <ContextMenu ref={menu.menuRef} isOpen={open} position={menu.contextMenu.position} onClose={close}>
        <div className="min-w-56">{children(close)}</div>
      </ContextMenu>
    </div>
  );
}

/** A bar button that acts at once, labelled like the ones that open a menu. */
export function ComposerToolbarButton({ icon: Icon, label, title, onClick, testId }: {
  icon: AppIcon;
  label: string;
  /** What the click does, where the word on the bar is shorter. */
  title?: string;
  onClick: () => void;
  testId?: string;
}) {
  const bar = useComposerBarLabels();
  return (
    <Button
      type="button"
      variant="ghost"
      onClick={onClick}
      className="h-9 max-md:h-11 max-md:min-w-11 justify-center gap-1.5 px-2 sm:px-2.5"
      title={title ?? label}
      aria-label={title ?? label}
      data-testid={testId}
    >
      <Icon className="w-4 h-4" />
      <span className={cn(bar.label, "text-sm")}>{label}</span>
    </Button>
  );
}

interface ItemProps {
  icon?: AppIcon;
  onSelect: () => void;
  /** A line under the label, as on the check items. */
  description?: string;
  /** Greyed out: the item can't do its job here yet, and says where to set it up. */
  muted?: boolean;
  testId?: string;
  children: React.ReactNode;
}

export function ComposerToolbarMenuItem({ icon: Icon, onSelect, description, muted, testId, children }: ItemProps) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onSelect}
      data-testid={testId}
      className={cn(CONTEXT_MENU_ITEM_CLASS, description && "items-start", muted && "text-muted-foreground")}
    >
      {Icon ? <Icon className={cn("w-4 h-4 shrink-0", description && "mt-0.5")} /> : null}
      <span className="flex-1">
        <span className="block">{children}</span>
        {description && <span className="block text-xs text-muted-foreground">{description}</span>}
      </span>
    </button>
  );
}

interface CheckItemProps {
  checked: boolean;
  onToggle: () => void;
  description?: string;
  disabled?: boolean;
  testId?: string;
  children: React.ReactNode;
}

/** A menu entry that stays open on click so several options can be set in one go. */
export function ComposerToolbarMenuCheckItem({ checked, onToggle, description, disabled, testId, children }: CheckItemProps) {
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={checked}
      onClick={onToggle}
      disabled={disabled}
      data-testid={testId}
      className={cn(CONTEXT_MENU_ITEM_CLASS, "items-start", disabled && "opacity-50")}
    >
      {/* A box, empty when off: with nothing drawn, an option that is off
          didn't look like something to switch on (compose-p3-17). */}
      <span
        className={cn(
          "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] border",
          checked ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/60",
        )}
        aria-hidden="true"
        data-check-box={checked ? "on" : "off"}
      >
        {checked && <Check className="w-3 h-3" />}
      </span>
      <span className="flex-1">
        <span className="block" data-menu-label="">{children}</span>
        {description && <span className="block text-xs text-muted-foreground">{description}</span>}
      </span>
    </button>
  );
}

interface RadioItemProps {
  checked: boolean;
  onSelect: () => void;
  testId?: string;
  children: React.ReactNode;
}

/** One choice of a group (message priority); stays open like the check items. */
export function ComposerToolbarMenuRadioItem({ checked, onSelect, testId, children }: RadioItemProps) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      onClick={onSelect}
      data-testid={testId}
      className={CONTEXT_MENU_ITEM_CLASS}
    >
      <span className="flex h-4 w-4 shrink-0 items-center justify-center" aria-hidden="true">
        {checked && <Check className="w-4 h-4" />}
      </span>
      <span className="flex-1" data-menu-label="">{children}</span>
    </button>
  );
}

interface PluginItemsProps {
  /** A surface of kind 'action' in lib/plugin-slot-catalog.ts. */
  surface: string;
  /** What the click is about; a function is read at click time. */
  context: Record<string, unknown> | (() => Record<string, unknown>);
  /** Called before the plugin gets the click, e.g. to close the menu. */
  onSelect?: () => void;
  /** Draw a separator before the entries (when the menu has its own above). */
  separator?: boolean;
  /**
   * The composer whose folding bars (PluginActions `fold`) this menu lists the
   * buttons of that didn't fit, read when the menu opens: the Options menu,
   * for the tools row, the header and the format buttons.
   */
  foldRoot?: RefObject<HTMLElement | null>;
}

/**
 * Buttons plugins declared for the composer's tools row
 * (composer-toolbar-actions), drawn like Attach and Templates, with their
 * words by the row's own rule. An action's shortcut is shown in its tooltip;
 * the composer binds it.
 *
 * They take the room the row's own tools leave (PluginActions `fold`), and
 * those that don't fit are in the Options menu (ComposerPluginMenuItems with
 * `foldRoot`). `alwaysVisible` is for a wrapping toolbar without an Options
 * menu (the quick reply).
 */
/** The composer a surface's context names, for what plugins set per composer. */
function contextComposerId(context: Record<string, unknown> | (() => Record<string, unknown>)): string | undefined {
  const value = (typeof context === "function" ? context() : context)?.composerId;
  return typeof value === "string" ? value : undefined;
}

export function ComposerPluginToolbarButtons({ surface, context, alwaysVisible = false }: { surface: "composer-toolbar-actions"; context: () => Record<string, unknown>; alwaysVisible?: boolean }) {
  const actions = usePluginActions(surface, { composerId: contextComposerId(context) });
  const labels = useComposerBarLabels();
  const runClick = useRunPluginAction();
  if (!alwaysVisible) {
    return (
      <PluginActions
        surface={surface}
        context={context}
        fold
        buttonClassName="h-9 max-md:h-11 max-md:min-w-11 gap-1.5 px-2 sm:px-2.5 text-foreground"
        labelClassName={labels.label}
      />
    );
  }
  if (actions.length === 0) return null;
  return (
    <>
      {actions.map((action) => {
        const Icon = actionIcon(action.icon);
        const tip = action.shortcut ? `${action.label} (${formatShortcutCombo(action.shortcut)})` : action.label;
        return (
          <Button
            key={`${action.pluginId}:${action.id}`}
            type="button"
            variant="ghost"
            className={cn("h-9 gap-1.5 px-2 sm:px-2.5 max-w-full", action.danger && "text-destructive")}
            title={tip}
            aria-label={action.label}
            aria-keyshortcuts={action.shortcut}
            aria-pressed={action.pressed}
            disabled={action.disabled}
            data-plugin-action={`${action.pluginId}:${action.id}`}
            onClick={() => { void runClick(action, surface, context()); }}
          >
            <Icon className="w-4 h-4 shrink-0" />
            <span className="text-sm truncate">{action.label}</span>
          </Button>
        );
      })}
    </>
  );
}

/**
 * Plugin buttons for the formatting toolbar (composer-format-actions), as
 * the editor's `extraActions`: drawn by the toolbar like its own buttons.
 */
export function useFormatToolbarActions(surface: "composer-format-actions", context: () => Record<string, unknown>): ToolbarExtraAction[] {
  const actions = usePluginActions(surface, { composerId: contextComposerId(context) });
  const runClick = useRunPluginAction();
  return useMemo(() => actions.map((action) => {
    const Icon = actionIcon(action.icon);
    return {
      key: `${action.pluginId}:${action.id}`,
      label: action.label,
      icon: <Icon className="w-4 h-4" />,
      onClick: () => { if (!action.disabled) void runClick(action, surface, context()); },
    };
  }), [actions, surface, context, runClick]);
}

/**
 * The same plugin buttons while the formatting toolbar is folded away (a
 * docked reply, a phone, Mountain View's compose window): icon buttons drawn
 * like the Formatting button, at the end of the tools row next to it. They
 * take the room the row's own tools leave; those that don't fit are in the
 * Options menu. A click keeps the text's selection, so the plugin can insert
 * at the caret.
 */
export function ComposerPluginFormatButtons({ surface, context, className }: { surface: "composer-format-actions"; context: () => Record<string, unknown>; className?: string }) {
  return (
    <PluginActions
      surface={surface}
      context={context}
      compact
      fold
      keepSelection
      className={cn("justify-end", className)}
      buttonClassName="h-9 w-9 max-md:h-11 max-md:w-11 px-0 text-foreground"
    />
  );
}


/** Entries plugins declared for a composer menu, drawn like the menu's own. */
export function ComposerPluginMenuItems({ surface, context, onSelect, separator, foldRoot }: PluginItemsProps) {
  const all = usePluginActions(surface, { composerId: contextComposerId(context) });
  const runClick = useRunPluginAction();
  const t = useTranslations("plugin_actions");
  // With foldRoot: only the bar's buttons that gave way, read as the menu opens.
  const [folded, setFolded] = useState<ReadonlySet<string> | null>(null);
  useLayoutEffect(() => {
    if (foldRoot) setFolded(foldedPluginActionKeys(foldRoot.current, surface));
  }, [foldRoot, surface]);
  const actions = foldRoot ? all.filter((a) => folded?.has(`${a.pluginId}:${a.id}`)) : all;
  if (actions.length === 0) return null;
  return (
    <div role="group" aria-label={t("section")} data-composer-plugin-items={surface}>
      {separator && <div role="separator" className="my-1 h-px bg-border" />}
      {actions.map((action) => {
        const Icon = actionIcon(action.icon);
        if (action.checked !== undefined) {
          // An option like the menu's own (plain text, read receipt): stays
          // open, so several can be set in one go.
          return (
            <ComposerToolbarMenuCheckItem
              key={`${action.pluginId}:${action.id}`}
              checked={action.checked}
              description={action.description}
              disabled={action.disabled}
              onToggle={() => { void runClick(action, surface, typeof context === "function" ? context() : context); }}
            >
              {action.label}
            </ComposerToolbarMenuCheckItem>
          );
        }
        return (
          <button
            key={`${action.pluginId}:${action.id}`}
            type="button"
            role="menuitem"
            title={action.pluginName}
            disabled={action.disabled}
            onClick={() => {
              onSelect?.();
              void runClick(action, surface, typeof context === "function" ? context() : context);
            }}
            className={cn(CONTEXT_MENU_ITEM_CLASS, action.danger && "text-destructive")}
          >
            <Icon className="w-4 h-4 shrink-0" />
            <span className="flex-1">
              <span className="block">{action.label}</span>
              {action.description && <span className="block text-xs text-muted-foreground">{action.description}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}
