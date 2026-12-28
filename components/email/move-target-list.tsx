"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Folder, FolderSearch, History, Search, Users, type AppIcon } from "@/components/icons";
import { standardRoleIcon } from "@/components/icons/mailbox-role-icon";
import { ContextMenuHeader, ContextMenuItem, ContextMenuSeparator, ContextMenuSubMenu } from "@/components/ui/context-menu";
import { useMailboxLabels } from "@/hooks/use-mailbox-labels";
import { siblingLabels } from "@/lib/plugin-mailbox-labels";
import { isComposingKey } from "@/lib/composing-key";
import { localizeMailboxName } from "@/lib/mailbox-label";
import type { Email, Mailbox } from "@/lib/jmap/types";
import {
  buildMoveMenu,
  countTargets,
  filterMoveNodes,
  firstEnabled,
  MOVE_FILTER_THRESHOLD,
  type MoveMenuModel,
  type MoveMenuNode,
} from "@/lib/move-menu";
import { noteMoveTarget, readRecentMoveTargets } from "@/lib/move-recent";
import { cn } from "@/lib/cn";

/** A folder's icon in a Move list, the sidebar's for the folders with a role. */
export function moveMailboxIcon(role?: string | null): AppIcon {
  return standardRoleIcon(role) ?? Folder;
}

type MoveMenuEmails = Array<Pick<Email, "mailboxIds" | "sourceAccountId">>;

/** The Move list for these messages, with this device's recent folders. */
export function useMoveMenu(
  mailboxes: Mailbox[],
  opts: {
    currentMailboxId?: string | null;
    ownerAccountId?: string;
    emails?: MoveMenuEmails;
    /** Whose folders these are, when not the active login's (MoveMenuModel.heading). */
    heading?: string;
  },
): MoveMenuModel {
  const locale = useLocale();
  const { currentMailboxId, ownerAccountId, emails, heading } = opts;
  return useMemo(
    () => ({ ...buildMoveMenu(mailboxes, { currentMailboxId, ownerAccountId, emails, locale, recentIds: readRecentMoveTargets }), heading }),
    [mailboxes, currentMailboxId, ownerAccountId, emails, locale, heading],
  );
}

/** Whether the list is long enough for a filter field and "Choose folder…". */
export function moveMenuIsLong(model: MoveMenuModel): boolean {
  return model.targetCount > MOVE_FILTER_THRESHOLD;
}

export function moveMenuIsEmpty(model: MoveMenuModel): boolean {
  return model.targetCount === 0 && model.others.length === 0;
}

interface MoveFolderListProps {
  model: MoveMenuModel;
  onPick: (mailboxId: string) => void;
  /**
   * `menu`: inside a ContextMenu; other accounts are submenus.
   * `dialog`: a list in a dialog; other accounts follow under their names.
   * `panel`: the phone's full-width panel (44px rows).
   */
  variant?: "menu" | "dialog" | "panel";
  /** Opens the Move dialog, which has the filter. Offered at the end of a long list. */
  onChooseFolder?: () => void;
  /** Always show the filter field (the dialog). */
  alwaysFilter?: boolean;
  /** Stable hook for integration tests: each row is `<prefix><mailbox id>`. */
  testIdPrefix?: string;
  /** Don't keep the pick as a recent folder (a copy, not a move). */
  noRecent?: boolean;
}

/**
 * The folders messages can be moved to (lib/move-menu.ts): recent ones, the
 * account's own folders nested and in mail-client order, the open folder
 * greyed, other reachable accounts under their names, and a filter field
 * once the list is long.
 *
 * Each folder with subfolders is wrapped in `data-native-submenu`, which keeps
 * the folder and its subfolders together as one group.
 */
export function MoveFolderList({
  model,
  onPick,
  variant = "menu",
  onChooseFolder,
  alwaysFilter = false,
  testIdPrefix = "move-to:",
  noRecent = false,
}: MoveFolderListProps) {
  const t = useTranslations("menuMove");
  const tSidebar = useTranslations("sidebar");
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const panel = variant === "panel";
  const showFilter = alwaysFilter || moveMenuIsLong(model);

  const baseLabel = (node: MoveMenuNode) =>
    localizeMailboxName(node.role, node.name, (key) => tSidebar(`mailboxes.${key}`));

  // The filter copies matching nodes. Carry the label on a view copy,
  // leaving the model and the ids used by onPick untouched.
  const labels = useMailboxLabels();
  type ViewNode = MoveMenuNode & { alias?: string };
  const labelOf = (node: ViewNode) => node.alias ?? baseLabel(node);
  const recentViews = new Map<MoveMenuNode, ViewNode>();
  const decorate = (items: MoveMenuNode[], path: string[] = []): ViewNode[] => {
    if (!labels.size) return items;
    const aliases = siblingLabels(items, labels, baseLabel);
    return items.map(node => {
      const alias = aliases?.get(node);
      const children = decorate(node.children, [...path, alias ?? node.name]);
      const view = { ...node, alias, children, path };
      if (model.recent.includes(node)) recentViews.set(node, view);
      return view;
    });
  };
  const nodes = filterMoveNodes(decorate(model.nodes), query, labelOf, locale);
  const others = model.others
    .map((account) => ({ ...account, nodes: filterMoveNodes(decorate(account.nodes), query, labelOf, locale) }))
    .filter((account) => countTargets(account.nodes) > 0);
  const filtering = query.trim().length > 0;

  const pick = (id: string) => {
    if (!noRecent) noteMoveTarget(model.accountId, id);
    onPick(id);
  };

  // The filter takes the focus as the list shows, so typing narrows it at
  // once. It can be hidden for a frame while its panel is placed.
  useEffect(() => {
    if (!showFilter || panel) return;
    let tries = 0;
    let frame = 0;
    const attempt = () => {
      const input = inputRef.current;
      if (!input) return;
      const visible = input.getClientRects().length > 0 && getComputedStyle(input).visibility !== "hidden";
      if (visible) {
        input.focus({ preventScroll: true });
        return;
      }
      if (++tries < 20) frame = requestAnimationFrame(attempt);
    };
    frame = requestAnimationFrame(attempt);
    return () => cancelAnimationFrame(frame);
  }, [showFilter, panel]);

  const row = (node: ViewNode, label: string, key: string, title?: string, ariaLabel?: string) => {
    const Icon = moveMailboxIcon(node.role);
    const summary = title ?? (node.current ? t("current_folder", { folder: label }) : label);
    const rowTitle = node.alias ? `${summary} (${node.name})` : summary;
    if (panel) {
      return (
        <button
          key={key}
          type="button"
          role="menuitem"
          data-mailbox-id={node.id}
          data-testid={`${testIdPrefix}${node.id}`}
          disabled={!node.enabled}
          onClick={() => pick(node.id)}
          className="w-full px-4 py-2.5 min-h-[44px] text-sm text-start flex items-center gap-3 hover:bg-muted focus-visible:bg-muted focus-visible:outline-none disabled:text-muted-foreground disabled:hover:bg-transparent"
          title={rowTitle}
          aria-label={ariaLabel}
        >
          <Icon className="w-5 h-5 flex-shrink-0" />
          <span className="truncate" dir="auto" data-menu-label="">{label}</span>
        </button>
      );
    }
    return (
      <ContextMenuItem
        key={key}
        icon={Icon}
        label={label}
        title={rowTitle}
        ariaLabel={ariaLabel}
        disabled={!node.enabled}
        testId={`${testIdPrefix}${node.id}`}
        onClick={() => pick(node.id)}
      />
    );
  };

  const tree = (list: MoveMenuNode[], parentPath: string[] = []): React.ReactNode =>
    list.map((node) => {
      const label = labelOf(node);
      const ancestors = parentPath.length > 0 ? parentPath : node.path;
      const ariaLabel = ancestors.length > 0 ? [...ancestors, label].join(" / ") : undefined;
      if (node.children.length === 0) return row(node, label, node.id, undefined, ariaLabel);
      return (
        <div key={node.id} data-native-submenu="">
          {row(node, label, node.id, undefined, ariaLabel)}
          <div className={panel ? "ps-6" : "ps-4"}>{tree(node.children, [...ancestors, label])}</div>
        </div>
      );
    });

  const recent = !filtering && !noRecent ? model.recent : [];
  const nothing = nodes.length === 0 && others.length === 0;
  const separator = panel ? <div className="h-px bg-border my-1" role="separator" /> : <ContextMenuSeparator />;

  return (
    <div data-move-folder-list="">
      {showFilter && (
        <div className={cn("sticky top-0 z-10 bg-background", panel ? "px-4 py-2" : "px-2 pt-1 pb-1")}>
          {/* The field is the whole box, so the app's focus ring goes round all of it. */}
          <div className="relative">
            <Search className="pointer-events-none absolute start-2 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || isComposingKey(e)) return;
                e.preventDefault();
                e.stopPropagation();
                const first = firstEnabled(nodes) ?? others.map((a) => firstEnabled(a.nodes)).find(Boolean);
                if (first) pick(first.id);
              }}
              placeholder={t("filter_placeholder")}
              aria-label={t("filter_placeholder")}
              className={cn("focus-inset w-full min-w-0 rounded-md border border-border bg-transparent ps-8 pe-2 text-sm", panel ? "h-10" : "h-8")}
              data-testid="move-filter"
              // Empty, it doesn't keep its submenu open when another entry of
              // the menu is hovered, though it has the focus (context-menu.tsx).
              data-menu-filter=""
            />
          </div>
        </div>
      )}

      {model.heading && (
        <div data-move-heading="">
          {panel ? (
            <div className="px-4 pt-3 pb-1 text-xs font-medium text-muted-foreground truncate" dir="auto" title={model.heading}>{model.heading}</div>
          ) : (
            <ContextMenuHeader>{model.heading}</ContextMenuHeader>
          )}
        </div>
      )}

      {recent.length > 0 && (
        <div data-move-recent="">
          {panel ? (
            <div className="px-4 pt-3 pb-1 text-xs font-medium text-muted-foreground flex items-center gap-1.5">
              <History className="w-3.5 h-3.5" />
              {t("recent")}
            </div>
          ) : (
            <ContextMenuHeader>{t("recent")}</ContextMenuHeader>
          )}
          {recent.map((original) => {
            const node = recentViews.get(original) ?? original;
            const label = [...node.path, labelOf(node)].join(" / ");
            return row({ ...node, children: [] }, label, `recent-${node.id}`, label);
          })}
          {separator}
        </div>
      )}

      {tree(nodes)}

      {nothing && (
        <div className={cn("text-sm text-muted-foreground", panel ? "px-4 py-3" : "px-3 py-2")}>{t("no_match")}</div>
      )}

      {others.length > 0 && (variant === "menu" ? (
        <>
          {nodes.length > 0 && <ContextMenuSeparator />}
          {others.map((account) => (
            <ContextMenuSubMenu
              key={account.accountId}
              icon={Users}
              label={account.name}
              testId={`move-account:${account.accountId}`}
            >
              {tree(account.nodes)}
            </ContextMenuSubMenu>
          ))}
        </>
      ) : (
        others.map((account) => (
          <div key={account.accountId} data-move-account={account.accountId}>
            {panel ? (
              <div className="px-4 pt-3 pb-1 text-xs font-medium text-muted-foreground truncate" title={account.name}>{account.name}</div>
            ) : (
              <ContextMenuHeader>{account.name}</ContextMenuHeader>
            )}
            {tree(account.nodes)}
          </div>
        ))
      ))}

      {onChooseFolder && moveMenuIsLong(model) && !filtering && (
        <>
          {separator}
          {panel ? (
            <button
              type="button"
              role="menuitem"
              onClick={onChooseFolder}
              className="w-full px-4 py-2.5 min-h-[44px] text-sm text-start flex items-center gap-3 hover:bg-muted"
              data-testid="move-choose-folder"
            >
              <FolderSearch className="w-5 h-5 flex-shrink-0" />
              <span data-menu-label="">{t("choose_folder")}</span>
            </button>
          ) : (
            <ContextMenuItem icon={FolderSearch} label={t("choose_folder")} onClick={onChooseFolder} testId="move-choose-folder" />
          )}
        </>
      )}
    </div>
  );
}
