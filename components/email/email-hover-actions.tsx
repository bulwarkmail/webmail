"use client";

import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { Email } from "@/lib/jmap/types";
import { useSettingsStore } from "@/stores/settings-store";
import type { HoverAction, HoverEntry } from "@/stores/settings-state";
import { cn } from "@/lib/cn";
import { flagColorOf, flagStarClass, type FlagColor } from "@/lib/flag-colors";
import { Trash2, Star, Mail, MailOpen, Archive, Inbox, Tag, ShieldAlert, ShieldCheck } from "@/components/icons";
import { useEmailStore } from "@/stores/email-store";
import { isOfOpenFolder, mailboxesInView } from "@/stores/email/routing";
import { archiveInboxTarget } from "@/lib/archive-inbox";
import { useArchiveActionEnabled, withoutArchiveIfOff } from "@/lib/archive-gate";
import { useTranslations } from "next-intl";
import { useIsMobile } from "@/hooks/use-media-query";
import { TagPicker } from "@/components/email/tag-picker";
import { ContextMenu } from "@/components/ui/context-menu";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useEmailTagScope } from "@/hooks/use-account-tags";
import { getEmailTagIds } from "@/lib/thread-utils";
import { PluginActions, primaryFirst, useMessageActionTarget, usePluginActions, useRowActionTarget } from "@/components/plugins/plugin-actions";
import { usePluginRowBadges } from "@/components/email/plugin-row-badges";
import { TEAM_ACTION_KEYS, useTeamActions, useTeamAssignPopover } from "@/components/team-mailboxes/team-actions";
import { TEAM_HOVER_ENTRY, hoverBarOrder, isHoverAction, pluginActionKey, pluginHoverEntry } from "@/lib/hover-actions";

interface EmailHoverActionsProps {
  email: Email;
  /**
   * Whether the row counts as unread, when that isn't the message's own state:
   * a conversation row is unread while any of its messages is.
   */
  unread?: boolean;
  /**
   * Whether the row counts as starred, when that isn't the message's own state:
   * a conversation row is starred while any of its messages is.
   */
  starred?: boolean;
  /** A conversation row's flag color: its newest starred message's (conversationFlagColor). */
  flagColor?: FlagColor;
  /** A conversation row's tags: every tag any of its messages has. */
  tagIds?: string[];
  backgroundClassName?: string;
  onToggleStar?: () => void;
  onMarkAsRead?: (read: boolean) => void;
  onDelete?: () => void;
  onArchive?: () => void;
  onSetTag?: (tagId: string | null) => void;
  onMarkAsSpam?: () => void;
  // When the email lives in a junk folder (incl. the aggregate "All Junk" view)
  // the spam quick-action flips to "not spam".
  isInJunk?: boolean;
  onUndoSpam?: () => void;
  // Hidden where marking spam is meaningless for self-authored mail (Drafts, Sent).
  spamApplicable?: boolean;
  /** Role of the folder the row is listed in; plugin buttons can be limited to some. */
  mailboxRole?: string | null;
  /**
   * Keep the actions on the row's first line (--list-item-height) rather than
   * centred on the whole row, as Gmail does when attachment chips make the
   * row taller.
   */
  pinToFirstLine?: boolean;
  onTextLine?: boolean;
}

interface PreMeasuredHoverPlacement {
  onLine: boolean;
  top?: number;
  height?: number;
}

/**
 * One-shot strip positions read while layout is clean (on pointerover/focus,
 * before React mounts the strip). Keyed by the element `reserveRowRoom`
 * resolves (`[data-row-actions-line]` for inline stacked rows, `[data-menu-row]`
 * otherwise) and consumed on mount so a later layout change never reuses an
 * old placement.
 */
const preMeasuredPlacement = new WeakMap<HTMLElement, PreMeasuredHoverPlacement>();

/**
 * Measures where the hover strip belongs inside `row` while layout is still
 * clean, so `reserveRowRoom` can write its initial `top`/`height` on mount
 * without forcing a layout or painting a shifted first frame.
 */
export function prepareHoverStripPlacement(row: HTMLElement | null): void {
  if (!row) return;
  const area = row.querySelector<HTMLElement>("[data-row-actions-line]");
  if (area) {
    const line = measureLastLine(area);
    if (line) preMeasuredPlacement.set(area, { onLine: true, top: line.top, height: line.height });
    else preMeasuredPlacement.delete(area);
    return;
  }
  const header = row.querySelector<HTMLElement>("[data-row-header]");
  if (header) {
    preMeasuredPlacement.set(row, { onLine: false, top: header.offsetTop + header.offsetHeight });
  } else {
    preMeasuredPlacement.set(row, { onLine: false });
  }
}

const ACTION_CONFIG: Record<HoverAction, {
  icon: typeof Trash2;
  titleKey: string;
  className?: string;
}> = {
  delete: {
    icon: Trash2,
    titleKey: "delete",
    className: "hover:text-destructive",
  },
  star: {
    icon: Star,
    titleKey: "star",
    className: "hover:text-foreground",
  },
  markRead: {
    icon: Mail,
    titleKey: "mark_read",
    className: "hover:text-foreground",
  },
  archive: {
    icon: Archive,
    titleKey: "archive",
    className: "hover:text-foreground",
  },
  tag: {
    icon: Tag,
    titleKey: "tag",
    className: "hover:text-foreground",
  },
  spam: {
    icon: ShieldAlert,
    titleKey: "spam",
    className: "hover:text-foreground",
  },
};

/** The icon an action shows on the row, for the settings that order them. */
export function hoverActionIcon(action: HoverAction): typeof Trash2 {
  return ACTION_CONFIG[action].icon;
}

/** The quick actions as shipped, before the user reorders them. */
const DEFAULT_HOVER_ACTIONS: readonly HoverAction[] = ['delete', 'star', 'markRead', 'archive'];
/** Gmail's row actions, in Gmail's order. */
const MOUNTAIN_VIEW_HOVER_ACTIONS: readonly HoverAction[] = ['archive', 'delete', 'markRead'];

/**
 * The buttons a Mountain View row shows on hover: Gmail's set while the user
 * has not chosen their own actions, and never the star, which the row
 * already leads with. Gmail's take the places of the app's own, so the team
 * and plugin buttons placed among them keep theirs (#2136).
 */
export function mountainViewHoverActions(configured: readonly HoverEntry[]): HoverEntry[] {
  const own = configured.filter(isHoverAction);
  const isDefault = own.length === DEFAULT_HOVER_ACTIONS.length
    && own.every((action, i) => action === DEFAULT_HOVER_ACTIONS[i]);
  const gmail = [...MOUNTAIN_VIEW_HOVER_ACTIONS];
  const entries = isDefault
    ? configured.flatMap((entry) => (isHoverAction(entry) ? gmail.splice(0, 1) : [entry]))
    : configured;
  return entries.filter((entry) => entry !== 'star');
}

const CORNER_CLASSES = {
  'top-right': 'top-1 right-1',
  'top-left': 'top-1 left-1',
  'bottom-right': 'bottom-1 right-1',
  'bottom-left': 'bottom-1 left-1',
} as const;

/** How far the inline strip keeps off the row's edges: the width of the row's outline. */
const STRIP_INSET = "var(--focus-ring-width, 2px)";

/**
 * How many plugin buttons a row's hover shows, the first in the user's order
 * (#2136): more would cover the row's sender and subject. The row's menu
 * lists them all.
 */
export const ROW_HOVER_PLUGIN_MAX = 2;

/**
 * Tells the row how wide the shown strip is: `--row-actions-w` and
 * `data-hover-actions-shown` on the row (the `[data-menu-row]` around it),
 * while the strip is on screen. In a right-to-left list the row's text keeps
 * clear of it by that much (globals.css), so a left-aligned English subject
 * isn't hidden under the buttons (mail-p3-10).
 *
 * A ref callback with a cleanup, defined once here so React calls it only
 * when the strip comes and goes. Holding the element in state cost every
 * row that mounts a second render pass (a search's results, a new folder).
 */
function reserveRowRoom(actions: HTMLDivElement | null): (() => void) | void {
  const row = actions?.closest<HTMLElement>("[data-row-actions-line], [data-menu-row]");
  if (!actions || !row) return;
  const onLine = row.hasAttribute("data-row-actions-line");
  // The date, tags and thread count can wrap onto a second line. Measure
  // only armed rows, and keep the strip below the whole header as it resizes.
  const header = onLine ? null : row.querySelector<HTMLElement>("[data-row-header]");
  let roomOn: HTMLElement | null = null;
  const release = () => {
    if (roomOn?.hasAttribute("data-hover-actions-shown")) roomOn.removeAttribute("data-hover-actions-shown");
  };
  const apply = () => {
    // Batch every layout read before any style or attribute write so a hover
    // never triggers read-after-write reflows.
    const headerTop = header ? header.offsetTop + header.offsetHeight : null;
    const linePlacement = onLine ? measureLastLine(row) : null;
    const room = onLine ? (linePlacement?.line ?? null) : row;
    const width = actions.offsetWidth;
    const lineRectHeight =
      room && onLine && width > 0 && !room.hasAttribute("data-hover-actions-shown")
        ? room.getBoundingClientRect().height
        : null;

    if (headerTop !== null) {
      const nextTop = `${headerTop}px`;
      if (actions.style.top !== nextTop) actions.style.top = nextTop;
    }
    if (linePlacement) {
      const nextHeight = `${linePlacement.height}px`;
      const nextTop = `${linePlacement.top}px`;
      if (actions.style.height !== nextHeight) actions.style.height = nextHeight;
      if (actions.style.top !== nextTop) actions.style.top = nextTop;
    }
    if (room !== roomOn) release();
    roomOn = room;
    if (!room) return;
    if (width > 0) {
      if (lineRectHeight !== null) room.style.setProperty("--row-line-h", `${lineRectHeight}px`);
      const nextWidth = `${width}px`;
      if (room.style.getPropertyValue("--row-actions-w") !== nextWidth) {
        room.style.setProperty("--row-actions-w", nextWidth);
      }
      if (!room.hasAttribute("data-hover-actions-shown")) room.setAttribute("data-hover-actions-shown", "");
    } else if (room.hasAttribute("data-hover-actions-shown")) {
      room.removeAttribute("data-hover-actions-shown");
    }
  };
  const pre = preMeasuredPlacement.get(row);
  if (pre) preMeasuredPlacement.delete(row);

  if (typeof ResizeObserver === "undefined") {
    apply();
    return release;
  }
  if (pre && pre.onLine === onLine) {
    // Apply the pre-measured position straight to style without reading layout,
    // then let ResizeObserver deliver the width measurement before paint.
    if (pre.height !== undefined) actions.style.height = `${pre.height}px`;
    if (pre.top !== undefined) actions.style.top = `${pre.top}px`;
  } else {
    // No matching pre-measured entry (e.g. layout or mode changed while armed):
    // measure synchronously so the strip always mounts in place.
    apply();
  }
  // Shown and hidden by CSS (hover, keyboard focus): its size says which.
  const observer = new ResizeObserver(apply);
  observer.observe(actions);
  if (header) observer.observe(header);
  if (onLine || header) observer.observe(row);
  return () => {
    observer.disconnect();
    release();
  };
}

function measureLastLine(area: HTMLElement): { line: HTMLElement; height: number; top: number } | null {
  const line = [...area.querySelectorAll<HTMLElement>("[data-row-line]")].filter((el) => el.offsetHeight > 0).pop();
  if (!line) return null;
  const lastChip = line.dataset.rowLine === "chips" ? line.firstElementChild?.lastElementChild : null;
  const box = lastChip instanceof HTMLElement ? lastChip : line;
  const lineHeight = line.tagName === "P" ? parseFloat(getComputedStyle(line).lineHeight) : NaN;
  const boxHeight = box.offsetHeight;
  const height = Number.isFinite(lineHeight) ? Math.min(lineHeight, boxHeight) : boxHeight;
  return { line, height, top: box.offsetTop + boxHeight - height };
}

export function EmailHoverActions({
  email,
  unread,
  starred,
  flagColor,
  tagIds,
  backgroundClassName = "bg-muted",
  onToggleStar,
  onMarkAsRead,
  onDelete,
  onArchive,
  onSetTag,
  onMarkAsSpam,
  isInJunk = false,
  onUndoSpam,
  spamApplicable = true,
  mailboxRole = null,
  pinToFirstLine = false,
  onTextLine = false,
}: EmailHoverActionsProps) {
  const tagScope = useEmailTagScope(email);
  const configuredHoverActions = useSettingsStore((state) => state.hoverActions);
  const mountainView = useSettingsStore((state) => state.interfaceLayout === 'mountain-view');
  const density = useSettingsStore((state) => state.density);
  const floatingElRef = useRef<HTMLDivElement | null>(null);
  const floatingRef = useCallback((el: HTMLDivElement | null) => {
    floatingElRef.current = el;
    return reserveRowRoom(el);
  }, []);
  const prevDensityRef = useRef(density);
  useLayoutEffect(() => {
    if (prevDensityRef.current === density) return;
    prevDensityRef.current = density;
    const el = floatingElRef.current;
    const header = el?.closest<HTMLElement>("[data-menu-row]")?.querySelector<HTMLElement>("[data-row-header]");
    if (el && header) el.style.top = `${header.offsetTop + header.offsetHeight}px`;
  }, [density]);
  const archiveActionEnabled = useArchiveActionEnabled();
  const hoverActions = withoutArchiveIfOff(
    mountainView ? mountainViewHoverActions(configuredHoverActions) : configuredHoverActions,
    archiveActionEnabled,
  );
  const hoverActionsMode = useSettingsStore((state) => state.hoverActionsMode);
  const hoverActionsCorner = useSettingsStore((state) => state.hoverActionsCorner);
  // The words the row's menu uses for the same actions (R10).
  const t = useTranslations("context_menu");
  const tP3 = useTranslations("mail_p3_actions");
  // In Archive the archive button brings mail back to the Inbox, as the row
  // menu's entry in its place does (mail-p3-4). The folder on screen is one
  // of the browsed login's (mailboxesInView), as Archive itself decides.
  const archiveMovesToInbox = useEmailStore((state) => !!archiveInboxTarget(mailboxesInView(state), state.selectedMailbox) && isOfOpenFolder(state, email));
  const isMobile = useIsMobile();
  // Buttons plugins add to the row (message-row-actions), where the user put
  // them among the app's own (#2136), else after them.
  // The row's badges too, for actions shown by a plugin's badge (hasBadge).
  const pluginTarget = useRowActionTarget(useMessageActionTarget(email), usePluginRowBadges(email));
  const pluginActions = usePluginActions("message-row-actions", {
    mailboxRole, accountKind: pluginTarget.accountKind, keywords: pluginTarget.keywords, badges: pluginTarget.badges,
  });
  const pluginContext = useMemo(() => ({ emailId: email.id }), [email.id]);
  // Team mailboxes: Assign to me, Assign to…, Unassign, Mark done / Reopen, always
  // there in a team mailbox's rows (no setting), where the user put them
  // (#2136), else after the configured buttons.
  const teamEntries = useTeamActions(email);
  const assignPopover = useTeamAssignPopover(email);

  // The tag quick-action opens the same picker the context menu and the reading
  // pane use. It is portalled to the body because every row sits inside a
  // `transform`ed virtual item, which would make a `fixed` child scroll with the
  // list and clip it at the scroller's edge.
  // The app's menu, under the button, with the picker in it.
  const tagMenu = useContextMenu<null>();
  const tagPickerOpen = tagMenu.contextMenu.isOpen;

  const isUnread = unread ?? !email.keywords?.$seen;
  const isStarred = starred ?? email.keywords?.$flagged;
  const currentTagIds = tagIds ?? getEmailTagIds(email.keywords);
  const hoverBackgroundClassName = backgroundClassName;

  if (isMobile) return null;
  const entries = hoverBarOrder(hoverActions, [
    ...(teamEntries.length > 0 ? [TEAM_HOVER_ENTRY] : []),
    ...primaryFirst(pluginActions).map((action) => pluginHoverEntry(`${action.pluginId}:${action.id}`)),
  ]);
  if (entries.length === 0) return null;

  const handleAction = (e: React.MouseEvent, action: HoverAction) => {
    e.stopPropagation();
    e.preventDefault();
    switch (action) {
      case "delete":
        onDelete?.();
        break;
      case "star":
        onToggleStar?.();
        break;
      case "markRead":
        onMarkAsRead?.(isUnread);
        break;
      case "archive":
        onArchive?.();
        break;
      case "tag": {
        // Previously this cleared every tag on the message, which is a no-op on
        // an untagged one - hence "clicking it does nothing". Open the picker.
        if (!onSetTag) break;
        if (assignPopover.isOpen) assignPopover.close();
        if (tagPickerOpen) tagMenu.closeContextMenu();
        else tagMenu.openContextMenuFrom(e.currentTarget as HTMLElement, null, "start");
        break;
      }
      case "spam":
        if (isInJunk) onUndoSpam?.();
        else onMarkAsSpam?.();
        break;
    }
  };

  const appButton = (actionId: HoverAction) => {
    const config = ACTION_CONFIG[actionId];
    if (!config) return null;
    if (actionId === "spam" && !spamApplicable) return null;
    const Icon = config.icon;

    // In a junk context the spam action becomes "not spam".
    const isNotSpam = actionId === "spam" && isInJunk;
    const DisplayIcon = actionId === "markRead"
      ? (isUnread ? MailOpen : Mail)
      : isNotSpam
        ? ShieldCheck
        : actionId === "archive" && archiveMovesToInbox
          ? Inbox
          : Icon;
    const title = isNotSpam ? t("not_spam")
      : actionId === "markRead" ? t(isUnread ? "mark_read" : "mark_unread")
      : actionId === "star" ? t(isStarred ? "unstar" : "star")
      : actionId === "spam" ? t("mark_as_spam")
      : actionId === "archive" && archiveMovesToInbox ? tP3("move_to_inbox")
      : t(config.titleKey);

    return (
      <button
        key={actionId}
        type="button"
        data-testid={`hover-action-${actionId}`}
        onClick={(e) => handleAction(e, actionId)}
        onDoubleClick={(e) => { e.stopPropagation(); e.preventDefault(); }}
        title={title}
        aria-label={title}
        aria-haspopup={actionId === "tag" ? "menu" : undefined}
        aria-expanded={actionId === "tag" ? tagPickerOpen : undefined}
        className={cn(
          "transition-colors duration-100 text-muted-foreground hover:bg-black/5 dark:hover:bg-white/10",
          // Gmail's are round 40px targets that darken rather than change hue.
          // On a row's first line they fill its height, so a compact row
          // (28 or 32px) holds them whole and centred (#2018).
          mountainView
            ? cn("rounded-full hover:text-foreground", pinToFirstLine && hoverActionsMode !== 'floating' ? "grid place-items-center h-full max-h-10 aspect-square" : "p-2")
            : cn("p-1.5 rounded-md", config.className),
        )}
      >
        <DisplayIcon
          className={cn(
            mountainView ? "w-5 h-5" : "w-4 h-4",
            actionId === "star" && isStarred && flagStarClass(flagColor ?? flagColorOf(email.keywords)),
          )}
        />
      </button>
    );
  };
  const teamButtons = () => (
      // Like the plugin buttons: in a narrow row the row's menu has them.
      <div key="team-actions" className="hidden @[20rem]/mail-row:flex flex-nowrap gap-0.5" data-team-hover-actions="">
        {teamEntries.map((entry) => {
          if (entry.kind !== "item") return null;
          const isAssignTo = entry.key === TEAM_ACTION_KEYS.assignTo;
          return (
            <button
              key={entry.key}
              ref={isAssignTo ? assignPopover.triggerRef : undefined}
              type="button"
              data-testid={`hover-${entry.testId}`}
              aria-haspopup={isAssignTo ? "dialog" : undefined}
              aria-expanded={isAssignTo ? assignPopover.isOpen : undefined}
              onClick={(e) => {
                e.stopPropagation();
                e.preventDefault();
                if (isAssignTo) {
                  if (tagPickerOpen) tagMenu.closeContextMenu();
                  assignPopover.toggleFrom(e.currentTarget);
                } else {
                  entry.run();
                }
              }}
              onDoubleClick={(e) => { e.stopPropagation(); e.preventDefault(); }}
              title={entry.label}
              aria-label={entry.label}
              className={cn(
                "transition-colors duration-100 text-muted-foreground hover:bg-black/5 dark:hover:bg-white/10",
                mountainView ? "p-2 rounded-full hover:text-foreground" : "p-1.5 rounded-md hover:text-foreground",
                isAssignTo && assignPopover.isOpen && "bg-black/10 dark:bg-white/15 text-foreground",
              )}
            >
              <entry.icon className={mountainView ? "w-5 h-5" : "w-4 h-4"} />
            </button>
          );
        })}
      </div>
  );
  // The plugin buttons: the first ROW_HOVER_PLUGIN_MAX in the order. In a
  // narrow list the row's menu has these: all of them in a row would lie over
  // the avatar, where a click meant to select hits Delete. In a wide one the
  // first few, and the row's menu has them all.
  let pluginButtons = 0;
  const actionButtons = entries.map((entry) => {
    if (entry === TEAM_HOVER_ENTRY) return teamButtons();
    const key = pluginActionKey(entry);
    if (key === null) return isHoverAction(entry) ? appButton(entry) : null;
    pluginButtons += 1;
    if (pluginButtons > ROW_HOVER_PLUGIN_MAX) return null;
    return (
      <div key={entry} className="hidden @[20rem]/mail-row:flex">
        <PluginActions
          surface="message-row-actions"
          context={pluginContext}
          target={pluginTarget}
          mailboxRole={mailboxRole}
          compact
          only={new Set([key])}
          buttonClassName={mountainView ? "h-auto p-2 rounded-full hover:bg-black/5 dark:hover:bg-white/10" : "h-auto p-1.5 rounded-md hover:bg-black/5 dark:hover:bg-white/10"}
          iconClassName={mountainView ? "w-5 h-5" : undefined}
        />
      </div>
    );
  });

  const tagPicker = onSetTag ? (
    <ContextMenu
      ref={tagMenu.menuRef}
      isOpen={tagPickerOpen}
      position={tagMenu.contextMenu.position}
      onClose={tagMenu.closeContextMenu}
      label={t("tag")}
    >
      {/* The menu is rendered in a portal, but React still bubbles its clicks to the row. */}
      <div
        data-testid="hover-tag-picker"
        className="w-56 max-w-[18rem]"
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.stopPropagation()}
      >
        <TagPicker selectedIds={currentTagIds} scope={tagScope} onToggle={(tagId) => onSetTag(tagId)} />
      </div>
    </ContextMenu>
  ) : null;

  // While the picker is open the row is no longer hovered, so the toolbar has to
  // stay mounted and visible or the picker would close under its own anchor.
  // Shown on keyboard focus too (R7), not only on hover. Only a control inside
  // the row counts, and only from the keyboard: a click focuses the row itself
  // (or the button clicked), and focus-within kept the toolbar on the open row.
  const visibilityClass = tagPickerOpen || assignPopover.isOpen ? "flex" : "hidden group-hover:flex group-has-[:focus-visible]:flex";

  if (hoverActionsMode === 'floating') {
    return (
      <div
        className={cn(
          "absolute z-10 items-center",
          visibilityClass,
          CORNER_CLASSES[hoverActionsCorner],
          !mountainView && hoverActionsCorner.startsWith('bottom') && "items-end",
        )}
        ref={mountainView ? undefined : floatingRef}
        data-floating-side={hoverActionsCorner.endsWith('left') ? 'left' : 'right'}
      >
        <div className="relative flex items-center rounded-lg shadow-md border border-border overflow-hidden bg-background">
          <div className={cn("absolute inset-0", hoverBackgroundClassName)} />
          <div className="relative flex items-center gap-0.5 px-1.5 py-0.5">
            {actionButtons}
          </div>
        </div>
        {tagPicker}
        {assignPopover.popover}
      </div>
    );
  }

  return (
    // Inset by the focus ring's width: the row's own outline (keyboard focus,
    // menu open) stays drawn around the strip instead of fading out under its
    // edge, which in dark mode read as a lighter strip on the blue (mail-p3-14).
    <div
      className={cn("absolute z-10 items-center", visibilityClass, onTextLine && "-end-1.5")}
      style={onTextLine ? undefined : {
        insetInlineEnd: STRIP_INSET,
        top: STRIP_INSET,
        // On the first line: the row's line height (--list-item-height,
        // 28 to 48px in Mountain View), so the buttons sit centred on it
        // and the chips below stay clear (#2018).
        bottom: pinToFirstLine ? undefined : STRIP_INSET,
        height: pinToFirstLine ? `calc(var(--list-item-height, 40px) - 2 * ${STRIP_INSET})` : undefined,
      }}
      data-hover-strip=""
      ref={reserveRowRoom}
    >
      <div
        className={cn(
          "relative w-8 h-full bg-background",
          "[mask-image:linear-gradient(to_right,transparent,black)] [-webkit-mask-image:linear-gradient(to_right,transparent,black)]",
          "rtl:[mask-image:linear-gradient(to_left,transparent,black)] rtl:[-webkit-mask-image:linear-gradient(to_left,transparent,black)]",
        )}
      >
        <div className={cn("absolute inset-0", hoverBackgroundClassName)} />
      </div>
      <div className="relative flex items-center h-full bg-background">
        <div className={cn("absolute inset-0", hoverBackgroundClassName)} />
        <div className={cn("relative flex items-center gap-0.5 h-full ps-0.5", !onTextLine && "pe-3")}>
          {actionButtons}
        </div>
      </div>
      {tagPicker}
      {assignPopover.popover}
    </div>
  );
}
