"use client";

import React, { useCallback } from "react";
import { samePropsExcept } from "@/lib/props-equal";
import { spamApplicableIn } from "@/lib/spam-applicable";
import { displayText } from "@/lib/bidi";
import { formatDate } from "@/lib/date-format";
import { cleanMailListPreview } from "@/lib/mail-list-preview";
import { rowA11yProps, rowLabel } from "./list-a11y";
import { emailListDate } from "@/lib/email-date";
import { emailPriority, type MessagePriority } from "@/lib/message-priority";
import { formatScheduledSendAt } from "@/lib/scheduled-send-label";
import { Email, ThreadGroup } from "@/lib/jmap/types";
import { cn } from "@/lib/cn";
import { conversationFlagColor, flagColorOf, flagStarClass, type FlagColor } from "@/lib/flag-colors";
import { ListAttachmentChips, useListHasAttachment } from "./attachment-chips";
import { VerificationCodeChip, useListVerificationCode } from "./verification-code-chip";
import type { Attachment } from "@/lib/jmap/types";
import { densityShowsAttachmentChips, densityShowsAvatar } from "@/lib/density";
import type { LoadListAttachments } from "@/lib/list-attachments";
import { SelectableAvatar } from "@/components/email/selectable-avatar";
import { ArrowDown, Paperclip, Star, Pin, Circle, ChevronRight, ChevronDown, Loader2, MessageSquare, CheckSquare, Square, Reply, Forward, CalendarClock, Folder } from "@/components/icons";
import type { AppIcon } from "@/components/icons";
import { useSettingsStore } from "@/stores/settings-store";
import { useAuthStore } from "@/stores/auth-store";
import { rowMessages } from "@/lib/conversation-row";
import { listRowWhere } from "@/stores/email/row-where";
import { KEYWORD_PALETTE } from "@/stores/settings-keywords";
import { useShallow } from "zustand/react/shallow";
import { useListRowShape } from "@/hooks/use-list-row-shape";
import { CardLines, TableCells } from "./list-rows/row-parts";
import type { RowFacts } from "./list-rows/row-facts";
import { accountTintKey } from "@/lib/account-utils";
import { useCvdColor } from "@/hooks/use-cvd-color";
import { CVD_CLASSES, cvdHue } from "@/lib/cvd-palette";
import { useUIStore } from "@/stores/ui-store";
import { useMediaQuery } from "@/hooks/use-media-query";
import { hasOldRows } from "@/stores/email/list-requests";
import { useEmailStore } from "@/stores/email-store";
import { isUnscopedSearchActive } from "@/stores/email/search-helpers";
import { useAccountStore, type AccountEntry } from "@/stores/account-store";
import { emailKeyFor, getThreadTagIds, getEmailTagIds, participantName } from "@/lib/thread-utils";
import { shownSender } from "@/lib/sender-name";
import { useKeywordFormat } from "@/hooks/use-keyword-format";
import { useEmailTagScope } from "@/hooks/use-account-tags";
import { useRowTagDisplay } from "@/hooks/use-tag-display";
import { TagBadge, TAG_LOZENGE_CLASS } from "./tag-badge";
import { ROW_TAG_GROUP_CLASS } from "./row-tag-classes";
import { useEmailDrag } from "@/hooks/use-email-drag";
import { useLongPress } from "@/hooks/use-long-press";
import { ThreadEmailItem } from "./thread-email-item";
import { EmailHoverActions, type HoverStripPlacement, measureInitialHoverPlacement } from "./email-hover-actions";
import { SearchSnippetText } from "./search-snippet-text";
import { PluginRowBadges } from "./plugin-row-badges";
import { TeamRowBadges } from "@/components/team-mailboxes/team-row-badges";
import { useOwnDomainAddress } from "@/hooks/use-own-domain-address";
import { isModifiedClick, pickFromOpen, pickRowsOnClick, RowActionsButton, RowSelectCheckbox, rowAccountTintSource, rowSurfaceClasses, SwipeReveal, useDesktopClicks, useRowPeople, useRowSwipe } from "@/components/email/list-row-parts";
import { AskRow, rowPlace } from "@/components/email/mail-ask";
import { RowTranslatorsProvider, useRowTranslators } from "@/components/email/row-translators";
import { localizeMailboxName } from "@/lib/mailbox-label";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";

/**
 * Unread bullet in the row gutter.
 *
 * It is absolutely positioned so it never widens the row. With an avatar it
 * sits in the avatar's wrapper and centres on the avatar: the avatar centres
 * itself against the row, so a dot anchored on the first line floats above
 * it once the row grows a chip line. Extra-compact rows have no avatar and
 * anchor it on their single line instead (top padding + half a line).
 */
/**
 * A mouse press on the row itself, i.e. one about to become a click that opens
 * it: a touch may be a scroll starting, and a press on a control inside the
 * row (checkbox, hover action, link) does something else.
 */
function isMousePressOnRow(e: React.PointerEvent): boolean {
  if (e.pointerType !== 'mouse' || e.button !== 0) return false;
  return !(e.target as Element).closest('button, input, a');
}

/**
 * Whether a row has been pointed at yet. The hover actions stay display:none
 * until the pointer is over the row, so mounting them for every row up front
 * only added a handful of icon buttons per row to every list render. They
 * mount on the first pointer-over and stay until a finger touches the row
 * (useArmOnPointerOver). Pointer-over rather than pointer-enter: when
 * a row slides under a resting pointer (the row above was just deleted from
 * its hover actions), the browser's pointerover comes from the list around
 * it, and React builds no onPointerEnter from that.
 */
/**
 * A conversation's names with its newest message's sender as a plugin shows
 * it (onSenderResolve, #633) in place of the name From gives.
 */
function withShownSender(names: string[], latest: Email, shown: { name: string; email: string } | null): string[] {
  const from = latest.from?.[0];
  if (!shown || !from) return names;
  const fromName = participantName(from);
  const shownName = participantName(shown);
  return names.map((name) => (name === fromName ? shownName : name));
}

/**
 * Role of the folder the list shows (sender vs recipient, junk actions). In
 * aggregate role views the selected mailbox is virtual, so the unified role
 * stands in for it.
 */
export function listMailboxRole(state: {
  mailboxes: { id: string; role?: string | null }[];
  selectedMailbox: string;
  isUnifiedView: boolean;
  unifiedRole: string | null;
}): string | undefined {
  return state.mailboxes.find((mb) => mb.id === state.selectedMailbox)?.role
    ?? (state.isUnifiedView ? (state.unifiedRole ?? undefined) : undefined);
}

/**
 * The folder a list row was listed in: its id (where a drag moves the
 * message from) and its role (sender or recipient, junk actions).
 */
export interface ListFolder {
  mailboxId: string;
  role: string | undefined;
}

const NO_LIST_FOLDER: ListFolder = { mailboxId: '', role: undefined };

/**
 * The folder a row belongs to. The message list hands it over (listFolder),
 * kept with the rows it was fetched for: following the selected folder
 * instead re-rendered every row on screen the moment another folder was
 * clicked, and showed the old rows with the new folder's sender or recipient
 * until the new ones came. A row drawn on its own reads the store.
 */
function useRowFolder(listFolder: ListFolder | undefined): ListFolder {
  const fromStore = useEmailStore(useShallow((state) => (listFolder
    ? NO_LIST_FOLDER
    : { mailboxId: state.selectedMailbox, role: listMailboxRole(state) })));
  return listFolder ?? fromStore;
}

/**
 * The account dot tells signed-in accounts apart. With a single account every
 * row would carry the same dot, so it only shows once there are two or more.
 */
function useShowAccountDot(tintListRowsByAccount: boolean): boolean {
  const enabled = useSettingsStore((state) => state.showAccountDot);
  const severalAccounts = useAccountStore((state) => state.accounts.length > 1);
  return enabled && severalAccounts && !tintListRowsByAccount;
}

/**
 * Rows swipe on a phone and on any touch screen, at any width: a tablet in
 * landscape draws the full desktop layout and keeps the phone's gesture
 * (#1831). The gesture listens to touch events only, so a mouse never swipes.
 */
function useSwipeRows(): boolean {
  const isMobile = useUIStore((state) => state.isMobile);
  const touchScreen = useMediaQuery("(pointer: coarse)");
  return isMobile || touchScreen;
}

/**
 * Hover actions mount on the first pointerover or keyboard focus in the row,
 * for the message it shows: a row the list keeps for the next message (see
 * useRowSlots) starts unarmed again, as a new row did, instead of carrying
 * the last message's hidden hover actions along.
 *
 * A finger takes them off again: with a mouse attached, a tap sets :hover
 * before it clicks, and would press the button that came up under it. Buttons
 * the mouse already brought up stay, and a finger can press them.
 */
function useArmOnPointerOver(messageKey = ''): [boolean, HoverStripPlacement | null, (row?: HTMLElement | null) => void, (e: React.PointerEvent<HTMLElement>) => void] {
  const [armed, setArmed] = React.useState<{ key: string; placement: HoverStripPlacement | null } | null>(null);
  const keyRef = React.useRef(messageKey);
  keyRef.current = messageKey;
  const armedKeyRef = React.useRef<string | null>(null);
  armedKeyRef.current = armed?.key ?? null;
  const arm = React.useCallback((row?: HTMLElement | null) => {
    if (armedKeyRef.current === keyRef.current) return;
    const placement = measureInitialHoverPlacement(row ?? null);
    setArmed({ key: keyRef.current, placement });
  }, []);
  // Forgotten as soon as the row shows another message, so coming back to
  // this one (back to the folder) finds it unarmed too, as a new row would.
  if (armed !== null && armed.key !== messageKey) setArmed(null);
  const onPointerOver = React.useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerType !== 'touch') return arm(e.currentTarget);
    // The menus the buttons open bubble here from outside the row; they need the buttons mounted.
    const target = e.target as Element;
    if (e.currentTarget.contains(target) && !target.closest('[data-hover-strip], [data-floating-side]')) setArmed(null);
  }, [arm]);
  const isArmed = armed?.key === messageKey;
  return [isArmed, isArmed ? armed.placement : null, arm, onPointerOver];
}

function UnreadDot({ besideAvatar }: { besideAvatar: boolean }) {
  const t = useRowTranslators()!.viewer;
  return (
    <div
      data-row-part="unread"
      className={cn('absolute -translate-y-1/2', besideAvatar ? '-start-2.5 top-1/2' : 'start-0.5')}
      style={besideAvatar ? undefined : { top: 'calc(var(--density-item-py) + 0.625rem)' }}
    >
      <Circle className="w-2 h-2 fill-unread text-unread" />
      <span className="sr-only">{t('unread')}</span>
    </div>
  );
}

/** The chip row under a row's preview: the verification code, then the attachments. */
function RowChips({ email, loadAttachments, onOpenAttachment, mountainView, mvRow }: {
  email: Email;
  loadAttachments?: LoadListAttachments;
  onOpenAttachment?: (attachment: Attachment) => void;
  /** Gmail's pill chips. */
  mountainView?: boolean;
  /** A one-line Mountain View row: the chips start under the subject, as in Gmail. */
  mvRow?: boolean;
}) {
  const showAttachmentChips = useSettingsStore((state) => state.showAttachmentChips && densityShowsAttachmentChips(state.density));
  const variant = mountainView || mvRow ? "mountain-view" : "default";
  const code = useListVerificationCode(email);
  // A compact one-line row shows its code before the subject (InlineRowCode).
  const leading = code && !(mvRow && !showAttachmentChips) ? <VerificationCodeChip code={code} variant={variant} /> : undefined;
  // The sender column is w-32 (lg:w-40) and the row line has gap-3 after it.
  const className = cn(variant === "mountain-view" ? "mt-2" : "mt-1.5", mvRow && "-mt-0.5 pb-2.5 ps-[8.75rem] lg:ps-[10.75rem]");
  // Most rows have no attachment: no loader for them, nor an empty chip row.
  // With the chips turned off, or in a compact density, only the code is left
  // (the paperclip stays).
  const mayHaveAttachments = email.hasAttachment || (email.attachments?.length ?? 0) > 0;
  if (showAttachmentChips && onOpenAttachment && mayHaveAttachments) {
    return <ListAttachmentChips email={email} load={loadAttachments} onOpen={onOpenAttachment} leading={leading} variant={variant} max={variant === "mountain-view" ? 3 : 2} className={className} />;
  }
  return leading ? <div className={cn("flex", className)}>{leading}</div> : null;
}

/**
 * A compact one-line Mountain View row has no chip line under it (no
 * attachment chips there): its verification code sits before the subject,
 * small enough for the row's 28 or 32px (#2031).
 */
function InlineRowCode({ email }: { email: Email }) {
  const code = useListVerificationCode(email);
  return code ? <VerificationCodeChip code={code} variant="mountain-view" className="h-6 me-2 gap-1.5 ps-2 pe-2.5 text-xs" /> : null;
}

/**
 * The fill behind Mountain View's hover actions, which has to match the row
 * they sit on (see the [data-mv-row] rules in globals.css).
 */
function mvHoverBackground(checked: boolean, unread: boolean, selected: boolean): string {
  const own = checked ? "bg-[var(--mv-nav-selected)]" : unread ? "bg-[var(--mv-row-unread)]" : "bg-[var(--mv-row-read)]";
  // The cursor fills the row in the dark theme only; the light one marks it
  // with a bar and keeps the row's colour (globals.css, #1702).
  return selected ? `${own} dark:bg-accent` : own;
}

/**
 * The strip the sender avatar sits in, from the row's leading edge to the
 * text and over the row's full height. A click anywhere in it ticks the row
 * instead of opening it, so a slightly missed avatar doesn't open the mail
 * (#1381). It is for pointers only: the avatar inside stays the checkbox
 * keyboards and screen readers use.
 */
function AvatarGutter({
  onToggle,
  children,
}: {
  onToggle: (e: React.MouseEvent) => void;
  children: React.ReactNode;
}) {
  return (
    <div
      data-select-gutter=""
      onClick={(e) => {
        e.stopPropagation();
        onToggle(e);
      }}
      // Two quick clicks tick and untick; they must not open the message too.
      onDoubleClick={(e) => e.stopPropagation()}
      // Hovering the strip shows the avatar's check, as hovering the avatar does.
      className="group/select -ms-3 flex flex-shrink-0 cursor-pointer items-center self-stretch ps-3"
      style={{
        marginBlock: 'calc(var(--density-item-py) * -1)',
        paddingBlock: 'var(--density-item-py)',
        marginInlineEnd: 'calc(var(--density-item-gap) * -1)',
        paddingInlineEnd: 'var(--density-item-gap)',
      }}
    >
      {children}
    </div>
  );
}

/**
 * Mountain View's leading controls: a checkbox and a star, both always
 * visible and both acting on the row without opening it. They take the slot
 * the default layout gives to the sender avatar. The checkbox reaches from
 * the row's leading edge over its full height, as in Gmail (#1381).
 */
function MvRowLead({
  checked,
  onToggleChecked,
  starred,
  flagColor,
  onToggleStar,
  selectLabel,
  starLabel,
}: {
  checked: boolean;
  onToggleChecked: (e: React.MouseEvent) => void;
  starred: boolean;
  flagColor: FlagColor | undefined;
  onToggleStar?: () => void;
  selectLabel: string;
  starLabel: string;
}) {
  return (
    <div className="flex flex-shrink-0 items-start self-stretch">
      <button
        type="button"
        role="checkbox"
        aria-checked={checked}
        aria-label={selectLabel}
        onClick={onToggleChecked}
        onDoubleClick={(e) => e.stopPropagation()}
        className="group/check -ms-3 flex items-start self-stretch ps-3 pe-0.5"
      >
        <span className="flex h-[var(--list-item-height)] items-center">
          <span
            className={cn(
              "p-1 rounded-full transition-colors group-hover/check:bg-foreground/10",
              checked && "text-primary"
            )}
          >
            {checked ? (
              <CheckSquare className="w-[18px] h-[18px]" />
            ) : (
              <Square className="w-[18px] h-[18px] text-muted-foreground" />
            )}
          </span>
        </span>
      </button>
      {onToggleStar && (
        <span className="flex h-[var(--list-item-height)] items-center">
          <button
            type="button"
            aria-label={starLabel}
            aria-pressed={starred}
            title={starLabel}
            onClick={(e) => {
              e.stopPropagation();
              onToggleStar();
            }}
            className="p-1 rounded-full transition-colors hover:bg-foreground/10"
          >
            <Star
              className={cn(
                "w-[18px] h-[18px]",
                starred ? flagStarClass(flagColor) : "text-muted-foreground/60"
              )}
            />
          </button>
        </span>
      )}
    </div>
  );
}

function MvMobileStar({
  starred,
  flagColor,
  onToggle,
  label,
}: {
  starred: boolean;
  flagColor: FlagColor | undefined;
  onToggle?: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={starred}
      title={label}
      disabled={!onToggle}
      onClick={(event) => {
        event.stopPropagation();
        onToggle?.();
      }}
      className="grid h-8 w-8 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/10 disabled:pointer-events-none"
    >
      <Star
        className={cn(
          "h-[18px] w-[18px]",
          starred ? flagStarClass(flagColor) : "text-muted-foreground/70"
        )}
      />
    </button>
  );
}

function StatusIcon({ icon: Icon, label, className }: { icon: AppIcon; label: string; className: string }) {
  return (
    <>
      <Icon className={className} />
      <span className="sr-only">{label}</span>
    </>
  );
}

/** The high/low priority mark of a received message (#1809); nothing for normal. */
function PriorityMark({ priority, label }: { priority: MessagePriority; label: string }) {
  if (priority === 'high') {
    return (
      <>
        <span aria-hidden="true" data-priority-mark="high" className="inline-block w-2 text-center text-sm font-bold leading-none text-destructive">!</span>
        <span className="sr-only">{label}</span>
      </>
    );
  }
  if (priority === 'low') return <StatusIcon icon={ArrowDown} label={label} className="w-3.5 h-3.5 text-muted-foreground/70" />;
  return null;
}

/** The priority a conversation row shows: high if any message is, else the latest message's. */
export function threadPriority(emails: readonly Email[], latest: Email): MessagePriority {
  if (emails.some((email) => emailPriority(email) === 'high')) return 'high';
  return emailPriority(latest) === 'low' ? 'low' : 'normal';
}

function priorityLabel(priority: MessagePriority, tStatus: (key: string) => string): string | false {
  return priority === 'high' ? tStatus('high_importance') : priority === 'low' ? tStatus('low_importance') : false;
}

/**
 * The row tint for an account's colour: the tag palette's, or the
 * colour-blind-safe palette's when that is on (#1968).
 */
function accountRowTintFor(color: string, colorBlindPalette: boolean): string | null {
  if (colorBlindPalette) return CVD_CLASSES[cvdHue(color) ?? "grey"].rowTint;
  return KEYWORD_PALETTE[accountTintKey(color)]?.rowTint ?? null;
}

function describeAccount(label: string | undefined, account: AccountEntry | undefined): string | undefined {
  const address = account?.email || account?.username;
  if (!label) return address;
  if (!address || address.toLowerCase() === label.toLowerCase()) return label;
  return `${label}, ${address}`;
}

/**
 * Small chip showing the originating folder of a message, rendered in the
 * aggregate "All …" views (All Mail / unified / cross-account) where rows come
 * from different folders. `email.sourceFolder` is stamped at fetch time.
 */
function SourceFolderTag({ name: serverName, role, tight }: { name: string; role?: string; tight?: boolean }) {
  // The sidebar's name for the folder: "Sent", not the server's "Sent Items".
  const tSidebar = useRowTranslators()!.sidebar;
  const name = localizeMailboxName(role, serverName, (key) => tSidebar(`mailboxes.${key}`));
  return (
    <span
      className={cn("inline-flex shrink-0 items-center gap-1 truncate rounded-full border border-border bg-muted/40 px-1.5 py-0.5 text-2xs text-muted-foreground", tight ? "max-w-[4.5rem]" : "max-w-[8rem]")}
      title={name}
    >
      <Folder className="h-3 w-3 shrink-0" />
      <span className="truncate">{name}</span>
    </span>
  );
}

/**
 * Whether rows show their folder chip: in the aggregate "All …" views, and in
 * search results that span every folder rather than the one picked in the
 * search panel (#1172). Rows of a single-folder list carry no sourceFolder.
 *
 * Such a row never subscribes to the view state: starting a search flips it
 * while the old list is still on screen, and every row re-rendered for a chip
 * it has nothing to put in.
 */
function useShowSourceFolder(sourceFolder: string | undefined): boolean {
  return useEmailStore((state) => !!sourceFolder && (state.isUnifiedView || isUnscopedSearchActive(state)));
}

/**
 * How many messages a collapsed thread stands for.
 *
 * Built from the tag lozenge so it lines up with the tags it sits next to: the
 * same shape, and the same group spacing.
 */
function ThreadCountPill({ count, hasUnread, title }: { count: number; hasUnread: boolean; title: string }) {
  return (
    <span
      data-row-part="replies"
      className={cn(
        TAG_LOZENGE_CLASS,
        "gap-0.5",
        hasUnread ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground",
      )}
      title={title}
    >
      <MessageSquare className="w-3 h-3" />
      <span aria-hidden="true">{count}</span>
      <span className="sr-only">{title}</span>
    </span>
  );
}

interface ThreadListItemProps {
  thread: ThreadGroup;
  isExpanded: boolean;
  /** emailKeyFor of the open message: ids repeat across accounts. */
  selectedEmailKey?: string;
  isLoading?: boolean;
  expandedEmails?: Email[];
  onToggleExpand: () => void;
  onCollapseAllThreads?: () => void;
  onEmailSelect: (email: Email) => void;
  /** The row was ticked or unticked by hand: Mountain View's cursor moves there (#1701). */
  onTick?: (email: Email) => void;
  onEmailDoubleClick?: (email: Email) => void;
  /** A mouse was pressed on the row: the click that follows will open it. */
  onPrefetch?: (email: Email) => void;
  /** A conversation row adds its thread key: its read and unread entries cover the conversation. */
  onContextMenu?: (e: React.MouseEvent, email: Email, conversationKey?: string) => void;
  onOpenConversation?: (thread: ThreadGroup) => void;
  /** The reading pane shows the conversation: the row opens it there and never unfolds. */
  conversationInReader?: boolean;
  /**
   * A conversation row passes all of its messages: starred while any of them
   * is, its star takes the star off all of them (#1985).
   */
  onToggleStar?: (email: Email, conversation?: Email[]) => void;
  /** A conversation row passes all of its messages: the change covers them all (#1683). */
  onMarkAsRead?: (email: Email, read: boolean, conversation?: Email[]) => void;
  onDelete?: (email: Email, conversation?: Email[]) => void;
  onArchive?: (email: Email, conversation?: Email[]) => void;
  onSetTag?: (emailId: string, tagId: string | null, emailKey?: string, conversation?: Email[]) => void;
  onMarkAsSpam?: (email: Email, conversation?: Email[]) => void;
  onUndoSpam?: (email: Email, conversation?: Email[]) => void;
  onOpenAttachment?: (email: Email, attachment: Attachment) => void;
  loadAttachments?: LoadListAttachments;
  /** The folder the row is listed in (see useRowFolder); a row on its own reads the store. */
  listFolder?: ListFolder;
  /** A reply in this conversation is saved as a draft: a red "Draft" before the subject (#1798). */
  hasReplyDraft?: boolean;
}

interface SingleEmailItemProps {
  email: Email;
  selected: boolean;
  onClick: () => void;
  onTick?: () => void;
  onDoubleClick?: () => void;
  onPrefetch?: () => void;
  onContextMenu?: (e: React.MouseEvent, email: Email) => void;
  onToggleStar?: () => void;
  onMarkAsRead?: (read: boolean) => void;
  onDelete?: () => void;
  onArchive?: () => void;
  onSetTag?: (tagId: string | null) => void;
  onMarkAsSpam?: () => void;
  onUndoSpam?: () => void;
  onOpenAttachment?: (attachment: Attachment) => void;
  loadAttachments?: LoadListAttachments;
  listFolder?: ListFolder;
  hasReplyDraft?: boolean;
}

/** The red "Draft" of a row whose conversation has a reply saved as a draft (#1798). */
function DraftMarker({ label, className }: { label: string; className?: string }) {
  return <span className={cn("shrink-0 text-sm font-medium text-[color-mix(in_oklab,var(--color-destructive)_80%,var(--color-foreground))]", className)} data-testid="row-reply-draft">{label}</span>;
}

const SingleEmailItem = React.forwardRef<HTMLDivElement, SingleEmailItemProps>(
  function SingleEmailItem({ email, selected, onClick, onTick, onDoubleClick, onPrefetch, onContextMenu, onToggleStar, onMarkAsRead, onDelete, onArchive, onSetTag, onMarkAsSpam, onUndoSpam, onOpenAttachment, loadAttachments, listFolder, hasReplyDraft = false }, ref) {
    const { viewer: t, batch: tBatch, hover: tHover, list: tStatus } = useRowTranslators()!;
    const tUnknown = t('unknown_sender');
    const tNoSubject = t('no_subject');
    // One subscription for the row's settings instead of one per setting: a
    // list draws fourteen or so of these rows at a time.
    const {
      showPreview, showTagChips, tintListRowsByTag, tintListRowsByAccount, density, timeFormat, showAvatarsInJunk,
      interfaceLayout, announceRowPreview, showRowActionButton, swipeRightAction, swipeLeftAction, tableColumns, hoverActionsInline,
    } = useSettingsStore(useShallow((state) => ({
      showPreview: state.showPreview,
      showTagChips: state.showTagChips,
      tintListRowsByTag: state.tintListRowsByTag,
      tintListRowsByAccount: state.tintListRowsByAccount,
      density: state.density,
      timeFormat: state.timeFormat,
      showAvatarsInJunk: state.showAvatarsInJunk,
      interfaceLayout: state.interfaceLayout,
      announceRowPreview: state.announceRowPreview,
      showRowActionButton: state.showRowActionButton,
      swipeRightAction: state.swipeRightAction,
      swipeLeftAction: state.swipeLeftAction,
      tableColumns: state.tableColumns,
      hoverActionsInline: state.hoverActionsMode !== 'floating',
    })));
    const desktopClicks = useDesktopClicks();
    const emailStore = useEmailStoreApi();
    const isUnread = !email.keywords?.$seen;
    const isStarred = email.keywords?.$flagged;
    const flagColor = flagColorOf(email.keywords);
    const isPinned = email.keywords?.['$pinned'] === true;
    const isAnswered = email.keywords?.$answered;
    const isForwarded = email.keywords?.$forwarded;
    const showPaperclip = useListHasAttachment(email, loadAttachments);
    const priority = emailPriority(email);
    // The role, not the folder list: the list is a new array on every
    // count update, and subscribing to it re-rendered every row for each.
    const { mailboxId: selectedMailbox, role: currentMailboxRole } = useRowFolder(listFolder);
    // Whether this row is ticked and whether anything is, not the selection
    // itself: a new selection (each tick, every folder switch) would draw
    // every row on screen again.
    const { isChecked, selecting, toggleEmailSelection, selectRangeEmails, isUnifiedView } = useEmailStore(useShallow((state) => ({
      isChecked: state.selectedEmailKeys.has(emailKeyFor(email)),
      selecting: state.selectedEmailKeys.size > 0,
      toggleEmailSelection: state.toggleEmailSelection,
      selectRangeEmails: state.selectRangeEmails,
      isUnifiedView: state.isUnifiedView,
    })));
    const { showRecipient, pluginSender, senderWarning, brandDomain, brandExact, hideJunkAvatarImages } = useRowPeople(email, currentMailboxRole, showAvatarsInJunk);
    const sender = shownSender(showRecipient ? (email.to?.[0] ?? email.from?.[0]) : (pluginSender ?? email.from?.[0]));
    // Every row's checkbox says which message it picks (not "Select emails").
    const selectRowLabel = tBatch('select_row', {
      sender: sender?.name || sender?.email || '',
      subject: displayText(email.subject) || t('no_subject'),
    });
    const formatAddress = useOwnDomainAddress();
    const tagScope = useEmailTagScope(email);
    const { sortTagIds, tagColor } = useKeywordFormat(tagScope);
    // Only a row with tags or a folder chip follows the list's width class.
    const { variant: tagVariant, placement: tagPlacement, tight: senderLineTight } = useRowTagDisplay((showTagChips && getEmailTagIds(email.keywords).length > 0) || !!email.sourceFolder);
    // The tint replaces the dot, and the dot can be switched off on its own (#912).
    const showAccountDot = useShowAccountDot(tintListRowsByAccount);
    // Show the originating folder in the aggregate "All …" views.
    const showSourceFolder = useShowSourceFolder(email.sourceFolder);
    // A folder chip fills a tight sender line: the tags go named in front of
    // the subject rather than shrinking to a letter.
    const tagsBesideSubject = tagPlacement === 'subject' || (senderLineTight && showSourceFolder);
    const getAccountById = useAccountStore((state) => state.getAccountById);
    const account = email.accountId ? getAccountById(email.accountId) : undefined;
    const accountColor = account?.avatarColor;
    // Drawn in the colour-blind-safe palette when that is on (#1968).
    const cvd = useCvdColor();
    const colorBlindPalette = useSettingsStore((state) => state.colorBlindPalette);
    const accountDotColor = accountColor ? cvd(accountColor) : undefined;
    const accountDescription = describeAccount(email.accountLabel, account);
    const isMobile = useUIStore((state) => state.isMobile);
    const swipeRows = useSwipeRows();
    // One line per row where the list has the full width; stacked on phones.
    const { oneLine: oneLineRow, table, cardLines } = useListRowShape();
    // Mountain View leads its rows with a checkbox and a clickable star
    // instead of an avatar, and marks unread with weight alone. Only the
    // one-line layout is shaped that way, so the two conditions travel
    // together.
    const mvRow = interfaceLayout === 'mountain-view' && oneLineRow;
    const rowLayout = mvRow ? "mv" : table ? "table" : cardLines ? "card" : oneLineRow ? "line" : "stacked";
    const mvMobileRow = interfaceLayout === 'mountain-view' && isMobile;
    const actionsOnTextLine = hoverActionsInline && rowLayout === 'stacked';
    const trimmedPreview = cleanMailListPreview(email.preview);
    const inlinePreview = showPreview && trimmedPreview ? ` ${trimmedPreview}` : '';
    // Search hits carry server snippets with the matched terms marked; they
    // replace the plain subject / preview so the user sees why a mail matched.
    const subjectSnippet = email.searchSnippet?.subject ?? null;
    const previewSnippet = showPreview ? (email.searchSnippet?.preview ?? null) : null;
    const scheduledSendLabel = email.isScheduled && email.scheduledSendAt
      ? formatScheduledSendAt(email.scheduledSendAt, timeFormat)
      : null;

    const tagIds = sortTagIds(getEmailTagIds(email.keywords));
    // The account tint stands in for the per-account dot, so it outranks the
    // tag tint - the tag still shows its own colour on its chip.
    const accountTintSource = rowAccountTintSource(email, accountColor, getAccountById);
    const accountRowTint = (tintListRowsByAccount && isUnifiedView && accountTintSource)
      ? accountRowTintFor(accountTintSource, colorBlindPalette)
      : null;
    const resolvedRowTint = accountRowTint
      ?? (tintListRowsByTag && tagIds[0] ? tagColor(tagIds[0]).rowTint : null);

    const { dragHandlers, isDragging } = useEmailDrag({
      email,
      sourceMailboxId: selectedMailbox,
    });

    const [hoverActionsArmed, hoverPlacement, armHoverActions, armOnPointerOver] = useArmOnPointerOver(emailKeyFor(email));
    const { onTouchStart, onTouchEnd, onTouchMove, onTouchCancel, isPressed } = useLongPress(
      useCallback((pos) => {
        onContextMenu?.(
          { preventDefault: () => {}, stopPropagation: () => {}, clientX: pos.clientX, clientY: pos.clientY } as React.MouseEvent,
          email
        );
      }, [onContextMenu, email]),
      isMobile
    );
    const longPressHandlers = { onTouchStart, onTouchEnd, onTouchMove, onTouchCancel };

    // Mobile swipe actions (Gmail-style). Desktop keeps hover actions + context menu.
    const { swipeEnabled, touchHandlers, offsetX, side: swipeSide, willCommit, consumeTap, meta: swipeMeta } = useRowSwipe({
      swipeRows,
      rightAction: swipeRightAction,
      leftAction: swipeLeftAction,
      run: {
        archive: onArchive,
        delete: onDelete,
        markRead: onMarkAsRead && (() => onMarkAsRead(isUnread)), // unread -> read, read -> unread
        star: onToggleStar,
        spam: onMarkAsSpam,
      },
      longPress: longPressHandlers,
    });

    const handleCheckboxClick = (e: React.MouseEvent) => {
      e.stopPropagation();
      if (e.shiftKey) {
        selectRangeEmails(email);
      } else {
        toggleEmailSelection(email);
      }
      onTick?.();
    };

    const handleContextMenu = (e: React.MouseEvent) => {
      onContextMenu?.(e, email);
    };

    // The row's name for screen readers, in the order people scan a row.
    const a11yLabel = rowLabel([
      isUnread && t('unread'),
      priorityLabel(priority, tStatus),
      sender?.name || (sender?.email && formatAddress(sender.email)) || tUnknown,
      hasReplyDraft && tStatus('draft'),
      displayText(email.subject) || tNoSubject,
      formatDate(emailListDate(email)),
      isPinned && tStatus('pinned'),
      isStarred && tStatus('starred'),
      isAnswered && tStatus('replied'),
      isForwarded && tStatus('forwarded'),
      showPaperclip && tStatus('has_attachment'),
      announceRowPreview && trimmedPreview,
    ]);

    // Once something is ticked, the whole row is the checkbox, as in phone
    // mail apps (#1014). Mountain View on the desktop opens the message and
    // keeps the ticks instead, as Gmail does (#1231).
    const togglesOnClick = selecting && !mvRow && !desktopClicks;

    const handleClick = (e: React.MouseEvent) => {
      if (swipeEnabled && consumeTap()) { return; }
      if (pickRowsOnClick(e, {
        toggle: () => { pickFromOpen(emailStore.getState); toggleEmailSelection(email); onTick?.(); },
        range: () => { pickFromOpen(emailStore.getState); selectRangeEmails(email); onTick?.(); },
      })) {
        return;
      } else if (togglesOnClick) {
        toggleEmailSelection(email);
        onTick?.();
      } else {
        // Mountain View keeps the ticked rows while a message is read, as
        // Gmail does, so selecting can carry on afterwards. (#1231)
        if (selecting && desktopClicks) emailStore.getState().clearSelection();
        onClick();
      }
    };

    const facts: RowFacts | null = table || cardLines ? {
      email,
      level: 1,
      names: sender?.name || (sender?.email && formatAddress(sender.email)) || tUnknown,
      subject: subjectSnippet ? <SearchSnippetText snippet={subjectSnippet} /> : (displayText(email.subject) || tNoSubject),
      unread: isUnread,
      starred: !!isStarred,
      flagColor,
      pinned: !!isPinned,
      answered: !!isAnswered,
      forwarded: !!isForwarded,
      attachment: showPaperclip,
      priority,
      date: scheduledSendLabel ?? formatDate(emailListDate(email)),
      size: email.size,
      total: 1,
      unreadCount: isUnread ? 1 : 0,
      tagIds: showTagChips ? tagIds : [],
      tagScope,
      account: isUnifiedView && accountDescription ? { label: accountDescription, color: showAccountDot ? accountDotColor : undefined } : undefined,
      draft: hasReplyDraft,
      checked: isChecked,
      selectLabel: selectRowLabel,
      onCheck: handleCheckboxClick,
      onToggleStar,
      onMarkAsRead,
      onDelete,
      onMenu: onContextMenu ? handleContextMenu : undefined,
      onToggleJunk: currentMailboxRole === 'junk' ? onUndoSpam : onMarkAsSpam,
      inJunk: currentMailboxRole === 'junk',
    } : null;

    const hoverActions = hoverActionsArmed && !email.isScheduled ? (
      <EmailHoverActions
        key={rowLayout + emailKeyFor(email)}
        email={email}
        backgroundClassName={resolvedRowTint ? resolvedRowTint : mvRow ? mvHoverBackground(isChecked, isUnread, selected) : ((selected || isChecked) ? "bg-accent" : "bg-muted")}
        onToggleStar={onToggleStar}
        onMarkAsRead={onMarkAsRead}
        onDelete={onDelete}
        onArchive={onArchive}
        onSetTag={onSetTag}
        onMarkAsSpam={onMarkAsSpam}
        onUndoSpam={onUndoSpam}
        isInJunk={currentMailboxRole === 'junk'}
        spamApplicable={spamApplicableIn(currentMailboxRole)}
        mailboxRole={currentMailboxRole ?? null}
        pinToFirstLine={mvRow}
        onTextLine={actionsOnTextLine}
        initialPlacement={hoverPlacement}
      />
    ) : null;

    return (
      <div
        ref={ref}
        {...dragHandlers}
        {...touchHandlers}
        data-testid="email-list-item"
        onPointerOver={armOnPointerOver}
        // The row itself takes focus on click and from the keyboard; its actions
        // come from Shift+F10 there, so only a control the keyboard focuses inside it arms them.
        onFocus={(e) => { if (e.target !== e.currentTarget && e.target.matches(':focus-visible')) armHoverActions(e.currentTarget); }}
        onPointerDown={(e) => {
          dragHandlers.onPointerDown?.();
          if (onPrefetch && isMousePressOnRow(e)) onPrefetch();
        }}
        data-email-id={email.id}
        data-subject={email.subject || ''}
        data-unread={isUnread ? 'true' : 'false'}
        data-starred={email.keywords?.$flagged ? 'true' : 'false'}
        data-mv-mobile-row={mvMobileRow ? "" : undefined}
        data-row-tinted={resolvedRowTint ? "" : undefined}
        data-mv-row={mvRow && !resolvedRowTint ? "" : undefined}
        data-checked={isChecked ? "" : undefined}
        {...rowA11yProps({
          rowKey: emailKeyFor(email),
          label: a11yLabel,
          selected,
          checked: isChecked,
          selectionMode: selecting,
          onToggleCheck: () => { toggleEmailSelection(email); onTick?.(); },
          onOpenMenu: onContextMenu ? handleContextMenu : undefined,
        })}
        className={cn(
          "@container/mail-row relative group cursor-pointer select-none transition-shadow duration-200 border-b border-border overflow-hidden",
          mvMobileRow && "border-b-transparent",
          rowSurfaceClasses({
            tint: resolvedRowTint, selected, checked: isChecked, unread: isUnread, mvRow, mvMobileRow, pressed: isPressed,
          }),
          isDragging && "opacity-50 scale-[0.98] ring-2 ring-primary/30",
        )}
        onClick={handleClick}
        onDoubleClick={(e) => {
          if (isModifiedClick(e)) return;
          if (!onDoubleClick || togglesOnClick) return;
          e.preventDefault();
          onDoubleClick();
        }}
        onContextMenu={handleContextMenu}
        data-menu-row=""
        style={{ minHeight: oneLineRow || cardLines ? undefined : 'var(--list-item-height)', touchAction: swipeEnabled ? 'pan-y pinch-zoom' : undefined }}
      >
        {showRowActionButton && onContextMenu && (
          <RowActionsButton label={tStatus('row_actions')} onOpen={handleContextMenu} />
        )}
        {swipeEnabled && swipeMeta && (
          <SwipeReveal meta={swipeMeta} side={swipeSide} willCommit={willCommit} />
        )}
        {facts ? (table ? <TableCells facts={facts} columns={tableColumns} /> : <CardLines facts={facts} lines={cardLines as 2 | 3} />) : (
        <div
          role="gridcell"
          data-row-text={rowLayout}
          className={cn('px-3', showRowActionButton && onContextMenu && 'pe-12', oneLineRow ? 'flex items-center' : 'flex items-start', mvRow && 'min-h-[var(--list-item-height)]', swipeEnabled && 'relative z-10 bg-inherit')}
          style={{ gap: 'var(--density-item-gap)', paddingBlock: mvRow ? undefined : 'var(--density-item-py)', transform: swipeEnabled && offsetX ? `translateX(${offsetX}px)` : undefined, transition: swipeEnabled && offsetX === 0 ? 'transform 200ms ease-out' : undefined }}
        >
          {/* Checkbox - only for the densities without an avatar while in selection mode */}
          {!mvRow && !densityShowsAvatar(density) && selecting && (
            <RowSelectCheckbox checked={isChecked} label={selectRowLabel} oneLine={oneLineRow} onClick={handleCheckboxClick} />
          )}

          {mvRow && (
            <MvRowLead
              checked={isChecked}
              onToggleChecked={handleCheckboxClick}
              starred={!!isStarred} flagColor={flagColor}
              onToggleStar={onToggleStar}
              selectLabel={selectRowLabel}
              starLabel={tHover('star')}
            />
          )}

          {!mvRow && densityShowsAvatar(density) && (
            <AvatarGutter onToggle={handleCheckboxClick}>
              <div className="relative flex flex-shrink-0">
                <SelectableAvatar
                  // Its image state is about the sender: a row that shows another message (useRowSlots) starts it afresh.
                  key={`${sender?.email ?? ''}|${sender?.name ?? ''}`}
                  name={sender?.name}
                  email={sender?.email}
                  size={oneLineRow ? "sm" : "md"}
                  className="shadow-sm"
                  disableImages={hideJunkAvatarImages}
                  senderWarning={senderWarning}
                  brandDomain={brandDomain}
                  brandExact={brandExact}
                  checked={isChecked}
                  onToggle={handleCheckboxClick}
                  selectLabel={selectRowLabel}
                />
                {isUnread && <UnreadDot besideAvatar />}
              </div>
            </AvatarGutter>
          )}

          {isUnread && !mvRow && !densityShowsAvatar(density) && (
            <UnreadDot besideAvatar={false} />
          )}

          <div data-row-actions-line={actionsOnTextLine ? "" : undefined} className={cn("flex-1 min-w-0", actionsOnTextLine && "relative")}>
            {oneLineRow ? (
              <>
              <div className={cn("flex items-center justify-between gap-3", mvRow && "min-h-[var(--list-item-height)]")}>
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  {isUnifiedView && email.accountId && accountColor && showAccountDot && (
                    <span
                      className="w-2 h-2 rounded-full flex-shrink-0"
                      style={{ backgroundColor: accountDotColor }}
                      title={accountDescription}
                    >
                      <span className="sr-only">{accountDescription}</span>
                    </span>
                  )}
                  <span data-row-part="sender" dir="auto" className={cn(
                    'w-32 min-w-0 shrink truncate text-sm lg:w-40',
                    isUnread ? (mvRow ? 'font-bold text-foreground' : 'font-semibold text-foreground') : 'font-medium text-foreground/80'
                  )}>
                    {sender?.name || (sender?.email && formatAddress(sender.email)) || tUnknown}
                  </span>
                  <div className={cn("flex min-w-0 flex-1 items-center overflow-hidden text-sm", mvRow ? "gap-0" : "gap-2")}>
                    {mvRow && !densityShowsAttachmentChips(density) && <InlineRowCode email={email} />}
                    {showTagChips && tagIds.length > 0 && (
                      <span className={cn(ROW_TAG_GROUP_CLASS, mvRow && "me-2")}>
                        {tagIds.map((id) => (
                          <TagBadge key={id} tagId={id} variant={tagVariant} scope={tagScope} className="max-w-[min(12rem,100%)]" />
                        ))}
                      </span>
                    )}
                    {hasReplyDraft && <DraftMarker label={tStatus('draft')} className={mvRow ? "me-2" : undefined} />}
                    <span data-row-part="subject" dir="auto" className={cn(
                      'min-w-0 truncate',
                      isUnread ? (mvRow ? 'font-bold text-foreground' : 'font-semibold text-foreground') : 'text-foreground/90'
                    )}>
                      <bdi>{subjectSnippet ? <SearchSnippetText snippet={subjectSnippet} /> : (displayText(email.subject) || tNoSubject)}</bdi>
                    </span>
                    <PluginRowBadges key={emailKeyFor(email)} email={email} className={mvRow ? "ms-2" : undefined} />
                    <TeamRowBadges email={email} />
                    {(previewSnippet || inlinePreview) && (
                      <span data-row-part="preview" dir="auto" className="min-w-0 flex-1 shrink-[9999] truncate text-muted-foreground">
                        {/* Gmail runs the snippet on from the subject after a dash. */}
                        {mvRow && '\u00a0-\u00a0'}
                        {previewSnippet ? <> <SearchSnippetText snippet={previewSnippet} /></> : (mvRow ? trimmedPreview : inlinePreview)}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2.5 shrink-0">
                  <PriorityMark priority={priority} label={priorityLabel(priority, tStatus) || ''} />
                  {isPinned && <StatusIcon icon={Pin} label={tStatus('pinned')} className="w-3.5 h-3.5 text-primary" />}
                  {isStarred && !mvRow && <StatusIcon icon={Star} label={tStatus('starred')} className={cn("w-3.5 h-3.5", flagStarClass(flagColor))} />}
                  {isAnswered && !mvRow && <StatusIcon icon={Reply} label={tStatus('replied')} className="w-3.5 h-3.5 text-muted-foreground" />}
                  {isForwarded && !mvRow && <StatusIcon icon={Forward} label={tStatus('forwarded')} className="w-3.5 h-3.5 text-muted-foreground" />}
                  {showPaperclip && <StatusIcon icon={Paperclip} label={tStatus('has_attachment')} className="w-3.5 h-3.5 text-muted-foreground" />}
                  {showSourceFolder && <SourceFolderTag name={email.sourceFolder!} role={email.sourceFolderRole} tight={senderLineTight} />}
                  {scheduledSendLabel ? (
                    <span
                      className={cn("inline-flex max-w-[11rem] shrink-0 items-center gap-1 truncate rounded-full border border-sky-500/20 bg-sky-500/10 px-2 py-0.5 text-xs font-medium tabular-nums text-sky-700 dark:text-sky-300")}
                      title={scheduledSendLabel}
                    >
                      <CalendarClock className="h-3 w-3 shrink-0" />
                      <span className="truncate">{scheduledSendLabel}</span>
                    </span>
                  ) : (
                    <span data-row-part="date" className={cn(
                      'text-xs tabular-nums',
                      isUnread ? (mvRow ? 'text-foreground font-bold' : 'text-foreground font-semibold') : 'text-muted-foreground'
                    )}>
                      {formatDate(emailListDate(email), mvRow ? { listStyle: 'mountain-view' } : undefined)}
                    </span>
                  )}
                </div>
              </div>
              {mvRow && (
                <RowChips key={emailKeyFor(email)} email={email} loadAttachments={loadAttachments} onOpenAttachment={onOpenAttachment} mvRow />
              )}
              </>
            ) : (
              <>
                <div data-row-header="" className="flex items-center justify-between gap-2 mb-1">
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    {isUnifiedView && email.accountId && accountColor && showAccountDot && (
                      <span
                        className="w-2 h-2 rounded-full flex-shrink-0"
                        style={{ backgroundColor: accountDotColor }}
                        title={accountDescription}
                      >
                        <span className="sr-only">{accountDescription}</span>
                      </span>
                    )}
                    <span data-row-part="sender" dir="auto" className={cn(
                      "flex-1 min-w-0 truncate text-sm",
                      isUnread
                        ? "font-bold text-foreground"
                        : "font-medium text-muted-foreground"
                    )}>
                      {sender?.name || (sender?.email && formatAddress(sender.email)) || tUnknown}
                    </span>
                    {showTagChips && !tagsBesideSubject && tagIds.length > 0 && (
                      <span className={ROW_TAG_GROUP_CLASS}>
                        {tagIds.map((id) => (
                          <TagBadge key={id} tagId={id} variant={senderLineTight && tagIds.length > 1 ? 'dot' : tagVariant} scope={tagScope} className="max-w-[min(12rem,100%)]" />
                        ))}
                      </span>
                  )}
                    <div className="flex shrink-0 items-center gap-1.5">
                      <PriorityMark priority={priority} label={priorityLabel(priority, tStatus) || ''} />
                      {isPinned && (
                        <StatusIcon icon={Pin} label={tStatus('pinned')} className="w-3.5 h-3.5 text-primary" />
                      )}
                      {isStarred && !mvMobileRow && (
                        <StatusIcon icon={Star} label={tStatus('starred')} className={cn("w-3.5 h-3.5", flagStarClass(flagColor))} />
                      )}
                      {isAnswered && (
                        <StatusIcon icon={Reply} label={tStatus('replied')} className="w-3.5 h-3.5 text-muted-foreground" />
                      )}
                      {isForwarded && (
                        <StatusIcon icon={Forward} label={tStatus('forwarded')} className="w-3.5 h-3.5 text-muted-foreground" />
                      )}
                      {showPaperclip && (
                        <StatusIcon icon={Paperclip} label={tStatus('has_attachment')} className="w-3.5 h-3.5 text-muted-foreground" />
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    {showSourceFolder && <SourceFolderTag name={email.sourceFolder!} role={email.sourceFolderRole} tight={senderLineTight} />}
                    {scheduledSendLabel ? (
                      <span
                        className="inline-flex max-w-[11rem] shrink-0 items-center gap-1 truncate rounded-full border border-sky-500/20 bg-sky-500/10 px-2 py-0.5 text-2xs font-medium tabular-nums text-sky-700 dark:text-sky-300"
                        title={scheduledSendLabel}
                      >
                        <CalendarClock className="h-3 w-3 shrink-0" />
                        <span className="truncate">{scheduledSendLabel}</span>
                      </span>
                    ) : (
                      <span data-row-part="date" className={cn(
                        "text-xs tabular-nums",
                        isUnread
                          ? "text-foreground font-semibold"
                          : "text-muted-foreground"
                      )}>
                        {formatDate(emailListDate(email))}
                      </span>
                    )}
                    {mvMobileRow && !(showPreview && density !== 'extra-compact' && density !== 'compact') && (
                      <MvMobileStar
                        starred={!!isStarred} flagColor={flagColor}
                        onToggle={onToggleStar}
                        label={tHover('star')}
                      />
                    )}
                  </div>
                </div>

                <div data-row-line="" className="mb-1 flex min-w-0 items-center gap-1.5">
                  {showTagChips && tagsBesideSubject && tagIds.length > 0 && (
                      <span className={ROW_TAG_GROUP_CLASS}>
                        {tagIds.map((id) => (
                          <TagBadge key={id} tagId={id} variant={tagVariant} scope={tagScope} className="max-w-[min(12rem,100%)]" />
                        ))}
                      </span>
                  )}
                  {hasReplyDraft && <DraftMarker label={tStatus('draft')} />}
                  <span data-row-part="subject" dir="auto" className={cn(
                    "flex-1 min-w-0 truncate text-sm",
                    isUnread
                      ? "font-semibold text-foreground"
                      : "font-normal text-foreground/90"
                  )}>
                    <bdi>{subjectSnippet ? <SearchSnippetText snippet={subjectSnippet} /> : (displayText(email.subject) || tNoSubject)}</bdi>
                  </span>
                  <PluginRowBadges key={emailKeyFor(email)} email={email} />
                  <TeamRowBadges email={email} />
                </div>

                {showPreview && density !== 'extra-compact' && density !== 'compact' && (
                  <div className={cn("flex min-w-0 items-center gap-1", !mvMobileRow && "contents")}>
                    <p data-row-line="" data-row-part="preview" dir="auto" className={cn(
                      "text-sm leading-relaxed text-muted-foreground",
                      mvMobileRow ? "line-clamp-1 min-w-0 flex-1" : density === 'comfortable' ? "line-clamp-2" : "line-clamp-1",
                    )}>
                      {previewSnippet ? <SearchSnippetText snippet={previewSnippet} /> : (trimmedPreview || t('no_preview_available'))}
                    </p>
                    {mvMobileRow && (
                      <MvMobileStar
                        starred={!!isStarred} flagColor={flagColor}
                        onToggle={onToggleStar}
                        label={tHover('star')}
                      />
                    )}
                  </div>
                )}
                <div data-row-line="chips"><RowChips key={emailKeyFor(email)} email={email} loadAttachments={loadAttachments} onOpenAttachment={onOpenAttachment} mountainView={mvMobileRow} /></div>
              </>
            )}
            {actionsOnTextLine && hoverActions}
          </div>
        </div>

        )}

        {/* Hover Quick Actions */}
        {!actionsOnTextLine && hoverActions && (
          // A cell of its own: a row holds cells, not buttons (SR-01).
          <div role="gridcell">{hoverActions}</div>
        )}
      </div>
    );
  }
);

/**
 * A list row. A conversation of one message is that message's row, drawn by
 * SingleEmailItem alone: the conversation row's hooks (swipe, long press,
 * drag, tags, sender check, a dozen store subscriptions) ran for it too,
 * only to hand everything to SingleEmailItem, which works it out again.
 */
const ThreadListItemRow = React.forwardRef<HTMLDivElement, ThreadListItemProps>(
  function ThreadListItemRow(props, ref) {
    const { thread } = props;
    // A conversation row holds state about its conversation: it is built
    // afresh for another one (see useRowSlots).
    if (thread.emailCount !== 1) return <ConversationRow key={thread.threadKey} {...props} ref={ref} />;
    const { latestEmail } = thread;
    const { onEmailSelect, onTick, onEmailDoubleClick, onPrefetch, onToggleStar, onMarkAsRead, onDelete, onArchive, onSetTag, onMarkAsSpam, onUndoSpam, onOpenAttachment } = props;
    return (
      <SingleEmailItem
        ref={ref}
        email={latestEmail}
        selected={props.selectedEmailKey === emailKeyFor(latestEmail)}
        onClick={() => onEmailSelect(latestEmail)}
        onTick={onTick ? () => onTick(latestEmail) : undefined}
        onDoubleClick={onEmailDoubleClick ? () => onEmailDoubleClick(latestEmail) : undefined}
        onPrefetch={onPrefetch ? () => onPrefetch(latestEmail) : undefined}
        onContextMenu={props.onContextMenu}
        onToggleStar={onToggleStar ? () => onToggleStar(latestEmail) : undefined}
        onMarkAsRead={onMarkAsRead ? (read) => onMarkAsRead(latestEmail, read) : undefined}
        onDelete={onDelete ? () => onDelete(latestEmail) : undefined}
        onArchive={onArchive ? () => onArchive(latestEmail) : undefined}
        onSetTag={onSetTag ? (color) => onSetTag(latestEmail.id, color, emailKeyFor(latestEmail)) : undefined}
        onMarkAsSpam={onMarkAsSpam ? () => onMarkAsSpam(latestEmail) : undefined}
        onUndoSpam={onUndoSpam ? () => onUndoSpam(latestEmail) : undefined}
        onOpenAttachment={onOpenAttachment ? (a) => onOpenAttachment(latestEmail, a) : undefined}
        loadAttachments={props.loadAttachments}
        listFolder={props.listFolder}
        hasReplyDraft={props.hasReplyDraft}
      />
    );
  }
);

const ConversationRow = React.forwardRef<HTMLDivElement, ThreadListItemProps>(
  function ConversationRow({
    onOpenAttachment,
    loadAttachments,
    thread,
    isExpanded,
    selectedEmailKey,
    isLoading = false,
    expandedEmails,
    onToggleExpand,
    onCollapseAllThreads,
    onEmailSelect,
    onTick,
    onEmailDoubleClick,
    onPrefetch,
    onContextMenu,
    onOpenConversation,
    conversationInReader = false,
    onToggleStar,
    onMarkAsRead,
    onDelete,
    onArchive,
    onSetTag,
    onMarkAsSpam,
    onUndoSpam,
    listFolder,
    hasReplyDraft = false,
  }, ref) {
  const emailStore = useEmailStoreApi();
    const { threads: t, viewer: tEmailViewer, batch: tBatch, hover: tHover, list: tStatus } = useRowTranslators()!;
    const tNoSubject = tEmailViewer('no_subject');
    const showPreview = useSettingsStore((state) => state.showPreview);
    const showTagChips = useSettingsStore((state) => state.showTagChips);
    const density = useSettingsStore((state) => state.density);
    const timeFormat = useSettingsStore((state) => state.timeFormat);
    const showAvatarsInJunk = useSettingsStore((state) => state.showAvatarsInJunk);
    const interfaceLayout = useSettingsStore((state) => state.interfaceLayout);
    const tableColumns = useSettingsStore((state) => state.tableColumns);
    const desktopClicks = useDesktopClicks();
    const isMobile = useUIStore((state) => state.isMobile);
    const swipeRows = useSwipeRows();
    const { latestEmail, participantNames, hasUnread, hasStarred, hasPinned, hasAnswered, hasForwarded, emailCount } = thread;
    const flagColor = conversationFlagColor(thread.emails);
    // Only the latest email's parts are loaded; an older one with the flag keeps the paperclip.
    const latestHasAttachment = useListHasAttachment(latestEmail, loadAttachments);
    const hasAttachment = latestHasAttachment || thread.emails.some((e) => e !== latestEmail && e.hasAttachment);
    const priority = threadPriority(thread.emails, latestEmail);
    // One line per row where the list has the full width; stacked on phones.
    const { oneLine: oneLineRow, table, cardLines } = useListRowShape();
    // Mountain View leads its rows with a checkbox and a clickable star
    // instead of an avatar, and marks unread with weight alone. Only the
    // one-line layout is shaped that way, so the two conditions travel
    // together.
    const mvRow = interfaceLayout === 'mountain-view' && oneLineRow;
    const rowLayout = mvRow ? "mv" : table ? "table" : cardLines ? "card" : oneLineRow ? "line" : "stacked";
    const mvMobileRow = interfaceLayout === 'mountain-view' && isMobile;
    const hoverActionsInline = useSettingsStore((state) => state.hoverActionsMode !== 'floating');
    const actionsOnTextLine = hoverActionsInline && rowLayout === 'stacked';
    // Mountain View's reader shows the conversation around the open message,
    // unless "Show the whole conversation" is off.
    const mvReadsConversation = useSettingsStore((state) => state.showConversationInReader);
    const trimmedPreview = cleanMailListPreview(latestEmail.preview);
    const inlinePreview = showPreview && trimmedPreview ? ` ${trimmedPreview}` : '';
    // In a search the matched mail need not be the thread's latest one: show
    // the snippet of whichever email in the thread carries one.
    const threadSnippet = thread.emails.find((e) => e.searchSnippet)?.searchSnippet ?? latestEmail.searchSnippet;
    const subjectSnippet = threadSnippet?.subject ?? null;
    const previewSnippet = showPreview ? (threadSnippet?.preview ?? null) : null;
    const scheduledSendLabel = latestEmail.isScheduled && latestEmail.scheduledSendAt
      ? formatScheduledSendAt(latestEmail.scheduledSendAt, timeFormat)
      : null;

    // The role, not the folder list: the list is a new array on every
    // count update, and subscribing to it re-rendered every row for each.
    const { mailboxId: selectedMailbox, role: currentMailboxRole } = useRowFolder(listFolder);
    // See SingleEmailItem: what the selection means for this row, not the selection.
    const { isChecked, selecting, selectRangeEmails, isUnifiedView } = useEmailStore(useShallow((state) => ({
      isChecked: thread.emails.some((e) => state.selectedEmailKeys.has(emailKeyFor(e))),
      selecting: state.selectedEmailKeys.size > 0,
      selectRangeEmails: state.selectRangeEmails,
      isUnifiedView: state.isUnifiedView,
    })));
    const showSourceFolder = useShowSourceFolder(latestEmail.sourceFolder);
    const getAccountById = useAccountStore((state) => state.getAccountById);
    const threadAccount = latestEmail.accountId ? getAccountById(latestEmail.accountId) : undefined;
    const threadAccountColor = threadAccount?.avatarColor;
    // Drawn in the colour-blind-safe palette when that is on (#1968).
    const cvd = useCvdColor();
    const colorBlindPalette = useSettingsStore((state) => state.colorBlindPalette);
    const threadAccountDotColor = threadAccountColor ? cvd(threadAccountColor) : undefined;
    const threadAccountDescription = describeAccount(latestEmail.accountLabel, threadAccount);
    const {
      showRecipient, pluginSender: threadPluginSender, senderWarning, brandDomain, brandExact, hideJunkAvatarImages,
    } = useRowPeople(latestEmail, currentMailboxRole, showAvatarsInJunk);
    const displayNames = showRecipient
      ? Array.from(new Set(
          thread.emails.flatMap(e => (e.to ?? []).map(participantName))
        )).slice(0, 4)
      : withShownSender(participantNames, latestEmail, threadPluginSender);
    const avatarPerson = shownSender(showRecipient ? latestEmail.to?.[0] : (threadPluginSender ?? latestEmail.from?.[0]));
    const selectRowLabel = tBatch('select_row', {
      sender: avatarPerson?.name || avatarPerson?.email || '',
      subject: displayText(latestEmail.subject) || tEmailViewer('no_subject'),
    });

    const { dragHandlers, isDragging: isThreadDragging } = useEmailDrag({
      email: latestEmail,
      sourceMailboxId: selectedMailbox,
      threadEmails: thread.emails,
      // What each of the row's actions takes (lib/conversation-row.ts).
      rowFor: (action) => rowMessages(thread.emails, action, listRowWhere(emailStore.getState, useAuthStore.getState().client)),
    });

    const [hoverActionsArmed, hoverPlacement, armHoverActions, armOnPointerOver] = useArmOnPointerOver();
    const { onTouchStart: threadOnTouchStart, onTouchEnd: threadOnTouchEnd, onTouchMove: threadOnTouchMove, onTouchCancel: threadOnTouchCancel, isPressed: isThreadPressed } = useLongPress(
      useCallback((pos) => {
        onContextMenu?.(
          { preventDefault: () => {}, stopPropagation: () => {}, clientX: pos.clientX, clientY: pos.clientY } as React.MouseEvent,
          latestEmail,
          thread.threadKey,
        );
      }, [onContextMenu, latestEmail, thread.threadKey]),
      isMobile
    );
    const threadLongPressHandlers = { onTouchStart: threadOnTouchStart, onTouchEnd: threadOnTouchEnd, onTouchMove: threadOnTouchMove, onTouchCancel: threadOnTouchCancel };

    // The same swipe as a single message's row (MAIL-27), on what the row's
    // actions act on: the newest message, or for read and unread the whole
    // conversation, which keeps the row bold while any of it is unread.
    const threadSwipeRightAction = useSettingsStore((state) => state.swipeRightAction);
    const threadSwipeLeftAction = useSettingsStore((state) => state.swipeLeftAction);
    const {
      swipeEnabled: threadSwipeEnabled, touchHandlers: threadTouchHandlers, offsetX: threadOffsetX,
      side: threadSwipeSide, willCommit: threadWillCommit, consumeTap: threadConsumeTap, meta: threadSwipeMeta,
    } = useRowSwipe({
      swipeRows,
      rightAction: threadSwipeRightAction,
      leftAction: threadSwipeLeftAction,
      run: {
        archive: onArchive && (() => onArchive(latestEmail, thread.emails)),
        delete: onDelete && (() => onDelete(latestEmail, thread.emails)),
        markRead: onMarkAsRead && (() => onMarkAsRead(latestEmail, hasUnread, thread.emails)),
        star: onToggleStar && (() => onToggleStar(latestEmail, thread.emails)),
        spam: onMarkAsSpam && (() => onMarkAsSpam(latestEmail, thread.emails)),
      },
      longPress: threadLongPressHandlers,
    });

    const tagScope = useEmailTagScope(latestEmail);
    const { sortTagIds, tagColor } = useKeywordFormat(tagScope);
    // A collapsed row speaks for every message under it, so it carries their tags too.
    const tagIds = sortTagIds(getThreadTagIds(thread.emails));
    const { variant: tagVariant, placement: tagPlacement, tight: senderLineTight } = useRowTagDisplay((showTagChips && tagIds.length > 0) || !!latestEmail.sourceFolder);
    // A folder chip fills a tight sender line: the tags go named in front of
    // the subject rather than shrinking to a letter.
    const tagsBesideSubject = tagPlacement === 'subject' || (senderLineTight && showSourceFolder);
    const tintListRowsByTag = useSettingsStore((state) => state.tintListRowsByTag);
    const tintListRowsByAccount = useSettingsStore((state) => state.tintListRowsByAccount);
    // The tint replaces the dot, and the dot can be switched off on its own (#912).
    const showAccountDot = useShowAccountDot(tintListRowsByAccount);
    const threadTintSource = rowAccountTintSource(latestEmail, threadAccountColor, getAccountById);
    const accountRowTint = (tintListRowsByAccount && isUnifiedView && threadTintSource)
      ? accountRowTintFor(threadTintSource, colorBlindPalette)
      : null;
    const rowTint = accountRowTint
      ?? ((tintListRowsByTag && tagIds[0]) ? tagColor(tagIds[0]).rowTint : null);

    const isSelected = selectedEmailKey === emailKeyFor(latestEmail) ||
      thread.emails.some(e => emailKeyFor(e) === selectedEmailKey);

    const announceRowPreview = useSettingsStore((state) => state.announceRowPreview);
    const showRowActionButton = useSettingsStore((state) => state.showRowActionButton);

    // A table's or a card's row is the newest message itself; the others hang below it.
    const newestKey = emailKeyFor(latestEmail);
    const emailsToShow = (expandedEmails || thread.emails).filter((e) => !(table || cardLines) || emailKeyFor(e) !== newestKey);

    // Toggle selection for all emails in this thread.
    const toggleThreadSelection = () => {
      if (hasOldRows(emailStore.getState())) return;
      const { selectedEmailKeys } = emailStore.getState();
      const allSelected = thread.emails.every(em => selectedEmailKeys.has(emailKeyFor(em)));
      const newSelection = new Set(selectedEmailKeys);
      thread.emails.forEach(em => {
        if (allSelected) {
          newSelection.delete(emailKeyFor(em));
        } else {
          newSelection.add(emailKeyFor(em));
        }
      });
      emailStore.setState({ selectedEmailKeys: newSelection, lastSelectedEmailKey: emailKeyFor(latestEmail) });
      onTick?.(latestEmail);
    };

    const handleThreadCheckboxClick = (e: React.MouseEvent) => {
      e.stopPropagation();
      if (e.shiftKey) {
        selectRangeEmails(latestEmail);
        onTick?.(latestEmail);
        return;
      }
      toggleThreadSelection();
    };

    // See SingleEmailItem: with rows ticked, a click ticks instead of opening.
    const threadTogglesOnClick = selecting && !mvRow && !desktopClicks;

    const handleHeaderClick = (e: React.MouseEvent) => {
      if (threadSwipeEnabled && threadConsumeTap()) { return; }
      if (pickRowsOnClick(e, {
        // Every message of the conversation.
        toggle: () => { pickFromOpen(emailStore.getState); toggleThreadSelection(); },
        range: () => { pickFromOpen(emailStore.getState); selectRangeEmails(latestEmail); onTick?.(latestEmail); },
      })) return;

      // In selection mode the row ticks the whole thread (#1014); the
      // chevron still unfolds it.
      const target = e.target as HTMLElement;
      if (threadTogglesOnClick && !target.closest('[data-expand-toggle]')) {
        toggleThreadSelection();
        return;
      }
      if (selecting && desktopClicks) emailStore.getState().clearSelection();

      // Mountain View opens the conversation in the reading pane, as Gmail
      // does, rather than unfolding it inside the list. On the phone too: the
      // separate phone thread view would list it newest first. (#1224)
      // A reader that shows one message leaves the conversation to that view.
      if (isMobile && onOpenConversation && !(mvMobileRow && mvReadsConversation)) {
        onOpenConversation(thread);
        return;
      }

      // So does the default layout, whose reading pane shows the conversation.
      if (((mvRow || mvMobileRow) && mvReadsConversation) || conversationInReader) {
        // Desktop keeps the ticked rows while the conversation is read (#1231).
        onEmailSelect(latestEmail);
        return;
      }

      if (target.closest('[data-expand-toggle]')) {
        onToggleExpand();
      } else {
        if (!isExpanded && !desktopClicks) {
          onCollapseAllThreads?.();
          onToggleExpand();
        }
        onEmailSelect(latestEmail);
      }
    };

    const handleContextMenu = (e: React.MouseEvent) => {
      onContextMenu?.(e, latestEmail, thread.threadKey);
    };

    const threadSubject = displayText(latestEmail.subject) || tNoSubject;
    const a11yLabel = rowLabel([
      hasUnread && tEmailViewer('unread'),
      priorityLabel(priority, tStatus),
      displayNames.join(', '),
      hasReplyDraft && tStatus('draft'),
      threadSubject,
      t('messages_tooltip', { count: emailCount }),
      formatDate(emailListDate(latestEmail)),
      hasPinned && tStatus('pinned'),
      hasStarred && tStatus('starred'),
      hasAnswered && tStatus('replied'),
      hasForwarded && tStatus('forwarded'),
      hasAttachment && tStatus('has_attachment'),
      announceRowPreview && trimmedPreview,
    ]);

    const facts: RowFacts | null = table || cardLines ? {
      email: latestEmail,
      level: 1,
      names: displayNames.join(', '),
      subject: subjectSnippet ? <SearchSnippetText snippet={subjectSnippet} /> : threadSubject,
      unread: hasUnread,
      starred: hasStarred,
      flagColor,
      pinned: hasPinned,
      answered: hasAnswered,
      forwarded: hasForwarded,
      attachment: hasAttachment,
      priority,
      date: scheduledSendLabel ?? formatDate(emailListDate(latestEmail)),
      size: thread.emails.reduce((sum, e) => sum + (e.size ?? 0), 0),
      total: emailCount,
      unreadCount: thread.emails.filter((e) => !e.keywords?.$seen).length,
      tagIds: showTagChips ? tagIds : [],
      tagScope,
      account: isUnifiedView && threadAccountDescription ? { label: threadAccountDescription, color: showAccountDot ? threadAccountDotColor : undefined } : undefined,
      draft: hasReplyDraft,
      thread: conversationInReader ? undefined : {
        expanded: isExpanded,
        loading: isLoading,
        label: isExpanded ? t('collapse_named', { subject: threadSubject }) : t('expand_named', { subject: threadSubject }),
        onToggle: onToggleExpand,
      },
      checked: isChecked,
      selectLabel: selectRowLabel,
      onCheck: handleThreadCheckboxClick,
      onToggleStar: onToggleStar && (() => onToggleStar(latestEmail, thread.emails)),
      onMarkAsRead: onMarkAsRead && ((read) => onMarkAsRead(latestEmail, read, thread.emails)),
      onDelete: onDelete && (() => onDelete(latestEmail, thread.emails)),
      onMenu: onContextMenu ? handleContextMenu : undefined,
      onToggleJunk: currentMailboxRole === 'junk'
        ? onUndoSpam && (() => onUndoSpam(latestEmail, thread.emails))
        : onMarkAsSpam && (() => onMarkAsSpam(latestEmail, thread.emails)),
      inJunk: currentMailboxRole === 'junk',
    } : null;

    const hoverActions = hoverActionsArmed && !latestEmail.isScheduled ? (
      <EmailHoverActions
        key={rowLayout}
        email={latestEmail}
        unread={hasUnread}
        starred={hasStarred}
        flagColor={flagColor}
        backgroundClassName={rowTint ? rowTint : mvRow ? mvHoverBackground(isChecked, hasUnread, isSelected) : ((isSelected || isChecked) ? "bg-accent" : "bg-muted")}
        onToggleStar={onToggleStar ? () => onToggleStar(latestEmail, thread.emails) : undefined}
        onMarkAsRead={onMarkAsRead ? (read) => onMarkAsRead(latestEmail, read, thread.emails) : undefined}
        onDelete={onDelete ? () => onDelete(latestEmail, thread.emails) : undefined}
        onArchive={onArchive ? () => onArchive(latestEmail, thread.emails) : undefined}
        tagIds={tagIds}
        onSetTag={onSetTag ? (color) => onSetTag(latestEmail.id, color, emailKeyFor(latestEmail), thread.emails) : undefined}
        onMarkAsSpam={onMarkAsSpam ? () => onMarkAsSpam(latestEmail, thread.emails) : undefined}
        onUndoSpam={onUndoSpam ? () => onUndoSpam(latestEmail, thread.emails) : undefined}
        isInJunk={currentMailboxRole === 'junk'}
        spamApplicable={spamApplicableIn(currentMailboxRole)}
        mailboxRole={currentMailboxRole ?? null}
        pinToFirstLine={mvRow}
        onTextLine={actionsOnTextLine}
        initialPlacement={hoverPlacement}
      />
    ) : null;

    return (
      <div ref={ref} role="presentation" className={cn(
        "border-b border-border",
        mvMobileRow && "border-b-transparent",
        isThreadDragging && "opacity-50 scale-[0.98] ring-2 ring-primary/30"
      )}>
        <div
          {...dragHandlers}
          {...threadTouchHandlers}
          onPointerOver={armOnPointerOver}
          // The row itself takes focus on click and from the keyboard; its actions
          // come from Shift+F10 there, so only a control the keyboard focuses inside it arms them.
          onFocus={(e) => { if (e.target !== e.currentTarget && e.target.matches(':focus-visible')) armHoverActions(e.currentTarget); }}
          onPointerDown={(e) => {
            dragHandlers.onPointerDown?.();
            if (onPrefetch && isMousePressOnRow(e)) onPrefetch(latestEmail);
          }}
          {...rowA11yProps({
            rowKey: emailKeyFor(latestEmail),
            label: a11yLabel,
            selected: isSelected && !isExpanded,
            expanded: conversationInReader ? undefined : isExpanded,
            checked: isChecked,
            selectionMode: selecting,
            onToggleCheck: toggleThreadSelection,
            onOpenMenu: onContextMenu ? handleContextMenu : undefined,
          })}
          // Every message in the conversation: the open one may be any of them.
          data-thread-keys={thread.emails.map((e) => emailKeyFor(e)).join(' ')}
          data-unread={hasUnread ? 'true' : 'false'}
          data-mv-mobile-row={mvMobileRow ? "" : undefined}
          data-row-tinted={rowTint ? "" : undefined}
          data-mv-row={mvRow && !rowTint ? "" : undefined}
          data-checked={isChecked ? "" : undefined}
          className={cn(
            "@container/mail-row relative group cursor-pointer select-none transition-shadow duration-200 overflow-hidden",
            rowSurfaceClasses({
              tint: rowTint, selected: isSelected, checked: isChecked, unread: hasUnread, mvRow, mvMobileRow,
              expanded: isExpanded, pressed: isThreadPressed,
            }),
          )}
          onClick={handleHeaderClick}
          onDoubleClick={(e) => {
            if (isModifiedClick(e)) return;
            if (!onEmailDoubleClick || threadTogglesOnClick) return;
            e.preventDefault();
            onEmailDoubleClick(latestEmail);
          }}
          onContextMenu={handleContextMenu}
          data-menu-row=""
          style={{ minHeight: oneLineRow || cardLines ? undefined : 'var(--list-item-height)', touchAction: threadSwipeEnabled ? 'pan-y pinch-zoom' : undefined }}
        >
          {showRowActionButton && onContextMenu && (
            <RowActionsButton label={tStatus('row_actions')} onOpen={handleContextMenu} />
          )}
          {threadSwipeEnabled && threadSwipeMeta && (
            <SwipeReveal meta={threadSwipeMeta} side={threadSwipeSide} willCommit={threadWillCommit} />
          )}
          {facts ? (table ? <TableCells facts={facts} columns={tableColumns} /> : <CardLines facts={facts} lines={cardLines as 2 | 3} />) : (
          <div
            role="gridcell"
            data-row-text={rowLayout}
            className={cn('px-3', showRowActionButton && onContextMenu && 'pe-12', oneLineRow ? 'flex items-center' : 'flex items-start', mvRow && 'min-h-[var(--list-item-height)]', threadSwipeEnabled && 'relative z-10 bg-inherit')}
            style={{ gap: 'var(--density-item-gap)', paddingBlock: mvRow ? undefined : 'var(--density-item-py)', transform: threadSwipeEnabled && threadOffsetX ? `translateX(${threadOffsetX}px)` : undefined, transition: threadSwipeEnabled && threadOffsetX === 0 ? 'transform 200ms ease-out' : undefined }}
          >
            {/* Checkbox for thread selection - only for the densities without an avatar while in selection mode */}
            {!mvRow && !densityShowsAvatar(density) && selecting && (
              <RowSelectCheckbox checked={isChecked} label={selectRowLabel} oneLine={oneLineRow} onClick={handleThreadCheckboxClick} />
            )}

            {mvRow && (
              <MvRowLead
                checked={isChecked}
                onToggleChecked={handleThreadCheckboxClick}
                starred={!!hasStarred} flagColor={flagColor}
                onToggleStar={onToggleStar ? () => onToggleStar(latestEmail, thread.emails) : undefined}
                selectLabel={selectRowLabel}
                starLabel={tHover('star')}
              />
            )}

            {!mvRow && densityShowsAvatar(density) && (
              <AvatarGutter onToggle={handleThreadCheckboxClick}>
                <div className="relative flex-shrink-0">
                  <SelectableAvatar
                    name={avatarPerson?.name}
                    email={avatarPerson?.email}
                    size={oneLineRow ? "sm" : "md"}
                    className="shadow-sm"
                    disableImages={hideJunkAvatarImages}
                    senderWarning={senderWarning}
                    brandDomain={brandDomain}
                    brandExact={brandExact}
                    checked={isChecked}
                    onToggle={handleThreadCheckboxClick}
                    selectLabel={selectRowLabel}
                  />
                  {hasUnread && <UnreadDot besideAvatar />}
                  {!isMobile && !conversationInReader && (
                    <button
                      data-expand-toggle
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleExpand();
                      }}
                      className={cn(
                        "absolute -bottom-2.5 left-1/2 -translate-x-1/2 p-0.5 rounded-full",
                        "transition-all duration-200",
                        "hover:bg-muted/50 hover:scale-110",
                        "active:scale-95",
                        "text-muted-foreground hover:text-foreground",
                        "bg-background border border-border"
                      )}
                      aria-expanded={isExpanded}
                      aria-label={isExpanded ? t('collapse_named', { subject: threadSubject }) : t('expand_named', { subject: threadSubject })}
                    >
                      {isLoading ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : isExpanded ? (
                        <ChevronDown className="w-3 h-3" />
                      ) : (
                        <ChevronRight className="w-3 h-3" />
                      )}
                    </button>
                  )}
                </div>
              </AvatarGutter>
            )}

            {hasUnread && !mvRow && !densityShowsAvatar(density) && (
              <UnreadDot besideAvatar={false} />
            )}

            <div data-row-actions-line={actionsOnTextLine ? "" : undefined} className={cn("flex-1 min-w-0", actionsOnTextLine && "relative")}>
              {oneLineRow ? (
                <>
                <div className={cn("flex flex-wrap items-center justify-between gap-3", mvRow && "min-h-[var(--list-item-height)]")}>
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    {isUnifiedView && latestEmail.accountId && threadAccountColor && showAccountDot && (
                      <span
                        className="w-2 h-2 rounded-full flex-shrink-0"
                        style={{ backgroundColor: threadAccountDotColor }}
                        title={threadAccountDescription}
                      >
                        <span className="sr-only">{threadAccountDescription}</span>
                      </span>
                    )}
                    {mvRow ? (
                      // Gmail puts the message count after the names, in grey.
                      <span data-mv-names="" className="flex w-32 min-w-0 shrink items-baseline gap-1 text-sm lg:w-40">
                        <span data-row-part="sender" dir="auto" className={cn('flex-1 min-w-0 truncate', hasUnread ? 'font-bold text-foreground' : 'font-medium text-foreground/80')}>
                          {displayNames.join(', ')}
                        </span>
                        <span className="shrink-0 text-xs text-muted-foreground" title={t('messages_tooltip', { count: emailCount })}>
                          {emailCount}
                        </span>
                      </span>
                    ) : (
                    <span data-row-part="sender" dir="auto" className={cn(
                      // Matches SingleEmailItem: the sender column sets where
                      // every row's tags and subject begin, so the two have to
                      // agree or thread rows sit 1rem further right.
                      'w-32 min-w-0 shrink truncate text-sm lg:w-40',
                      hasUnread ? 'font-semibold text-foreground' : 'font-medium text-foreground/80'
                    )}>
                      {displayNames.join(', ')}
                    </span>
                    )}
                    <div className={cn("flex min-w-0 flex-1 items-center overflow-hidden text-sm", mvRow ? "gap-0" : "gap-2")}>
                      {mvRow && !densityShowsAttachmentChips(density) && <InlineRowCode email={latestEmail} />}
                      {showTagChips && tagIds.length > 0 && (
                        <span className={cn(ROW_TAG_GROUP_CLASS, mvRow && "me-2")}>
                          {tagIds.map((id) => (
                            <TagBadge key={id} tagId={id} variant={tagVariant} scope={tagScope} className="max-w-[min(12rem,100%)]" />
                          ))}
                        </span>
                      )}
                      {hasReplyDraft && <DraftMarker label={tStatus('draft')} className={mvRow ? "me-2" : undefined} />}
                      <span data-row-part="subject" dir="auto" className={cn(
                        'min-w-0 truncate',
                        hasUnread ? (mvRow ? 'font-bold text-foreground' : 'font-semibold text-foreground') : 'text-foreground/90'
                      )}>
                        <bdi>{subjectSnippet ? <SearchSnippetText snippet={subjectSnippet} /> : (displayText(latestEmail.subject) || tNoSubject)}</bdi>
                      </span>
                      <PluginRowBadges email={latestEmail} className={mvRow ? "ms-2" : undefined} />
                      <TeamRowBadges email={latestEmail} />
                      {(previewSnippet || inlinePreview) && (
                        <span data-row-part="preview" dir="auto" className="min-w-0 flex-1 shrink-[9999] truncate text-muted-foreground">
                          {mvRow && '\u00a0-\u00a0'}
                          {previewSnippet ? <> <SearchSnippetText snippet={previewSnippet} /></> : (mvRow ? trimmedPreview : inlinePreview)}
                        </span>
                      )}
                    </div>
                  </div>
                  {/* Fixed controls wrap together instead of overflowing the text lane. */}
                  <div className="flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2.5 text-sm">
                    {!mvRow && (
                      <ThreadCountPill
                        count={emailCount}
                        hasUnread={hasUnread}
                        title={t('messages_tooltip', { count: emailCount })}
                      />
                    )}
                    <PriorityMark priority={priority} label={priorityLabel(priority, tStatus) || ''} />
                    {hasPinned && <StatusIcon icon={Pin} label={tStatus('pinned')} className="w-3.5 h-3.5 text-primary" />}
                    {hasStarred && !mvRow && <StatusIcon icon={Star} label={tStatus('starred')} className={cn("w-3.5 h-3.5", flagStarClass(flagColor))} />}
                    {hasAnswered && !mvRow && <StatusIcon icon={Reply} label={tStatus('replied')} className="w-3.5 h-3.5 text-muted-foreground" />}
                    {hasForwarded && !mvRow && <StatusIcon icon={Forward} label={tStatus('forwarded')} className="w-3.5 h-3.5 text-muted-foreground" />}
                    {hasAttachment && <StatusIcon icon={Paperclip} label={tStatus('has_attachment')} className="w-3.5 h-3.5 text-muted-foreground" />}
                    {showSourceFolder && <SourceFolderTag name={latestEmail.sourceFolder!} role={latestEmail.sourceFolderRole} tight={senderLineTight} />}
                    {scheduledSendLabel ? (
                      <span
                        className={cn("inline-flex max-w-[11rem] shrink-0 items-center gap-1 truncate rounded-full border border-sky-500/20 bg-sky-500/10 px-2 py-0.5 text-xs font-medium tabular-nums text-sky-700 dark:text-sky-300")}
                        title={scheduledSendLabel}
                      >
                        <CalendarClock className="h-3 w-3 shrink-0" />
                        <span className="truncate">{scheduledSendLabel}</span>
                      </span>
                    ) : (
                      <span data-row-part="date" className={cn(
                        'text-xs tabular-nums',
                        hasUnread ? (mvRow ? 'text-foreground font-bold' : 'text-foreground font-semibold') : 'text-muted-foreground'
                      )}>
                        {formatDate(emailListDate(latestEmail), mvRow ? { listStyle: 'mountain-view' } : undefined)}
                      </span>
                    )}
                  </div>
                </div>
                {mvRow && (
                  <RowChips
                    email={latestEmail}
                    loadAttachments={loadAttachments}
                    onOpenAttachment={onOpenAttachment ? (a) => onOpenAttachment(latestEmail, a) : undefined}
                    mvRow
                  />
                )}
                </>
              ) : (
                <>
                  <div data-row-header="" className="flex flex-wrap items-center justify-between gap-2 mb-1">
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      {isUnifiedView && latestEmail.accountId && threadAccountColor && showAccountDot && (
                        <span
                          className="w-2 h-2 rounded-full flex-shrink-0"
                          style={{ backgroundColor: threadAccountDotColor }}
                          title={threadAccountDescription}
                        >
                          <span className="sr-only">{threadAccountDescription}</span>
                        </span>
                      )}
                      <span data-row-part="sender" dir="auto" className={cn(
                        "flex-1 min-w-0 truncate text-sm",
                        hasUnread
                          ? "font-bold text-foreground"
                          : "font-medium text-muted-foreground"
                      )}>
                        {displayNames.join(", ")}
                      </span>
                      {showTagChips && !tagsBesideSubject && tagIds.length > 0 && (
                        <span className={ROW_TAG_GROUP_CLASS}>
                          {tagIds.map((id) => (
                            <TagBadge key={id} tagId={id} variant={senderLineTight && tagIds.length > 1 ? 'dot' : tagVariant} scope={tagScope} className="max-w-[min(12rem,100%)]" />
                          ))}
                        </span>
                      )}
                    </div>
                    {/* Fixed controls wrap together instead of overflowing the text lane. */}
                    <div className="flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1.5">
                      <ThreadCountPill
                        count={emailCount}
                        hasUnread={hasUnread}
                        title={t('messages_tooltip', { count: emailCount })}
                      />
                      <div className="flex shrink-0 items-center gap-1.5">
                        <PriorityMark priority={priority} label={priorityLabel(priority, tStatus) || ''} />
                        {hasPinned && (
                          <StatusIcon icon={Pin} label={tStatus('pinned')} className="w-3.5 h-3.5 text-primary" />
                        )}
                        {hasStarred && !mvMobileRow && (
                          <StatusIcon icon={Star} label={tStatus('starred')} className={cn("w-3.5 h-3.5", flagStarClass(flagColor))} />
                        )}
                        {hasAnswered && (
                          <StatusIcon icon={Reply} label={tStatus('replied')} className="w-3.5 h-3.5 text-muted-foreground" />
                        )}
                        {hasForwarded && (
                          <StatusIcon icon={Forward} label={tStatus('forwarded')} className="w-3.5 h-3.5 text-muted-foreground" />
                        )}
                        {hasAttachment && (
                          <StatusIcon icon={Paperclip} label={tStatus('has_attachment')} className="w-3.5 h-3.5 text-muted-foreground" />
                        )}
                      </div>
                      {showSourceFolder && <SourceFolderTag name={latestEmail.sourceFolder!} role={latestEmail.sourceFolderRole} tight={senderLineTight} />}
                      {scheduledSendLabel ? (
                        <span
                          className="inline-flex max-w-[11rem] shrink-0 items-center gap-1 truncate rounded-full border border-sky-500/20 bg-sky-500/10 px-2 py-0.5 text-2xs font-medium tabular-nums text-sky-700 dark:text-sky-300"
                          title={scheduledSendLabel}
                        >
                          <CalendarClock className="h-3 w-3 shrink-0" />
                          <span className="truncate">{scheduledSendLabel}</span>
                        </span>
                      ) : (
                        <span data-row-part="date" className={cn(
                          "text-xs tabular-nums",
                          hasUnread
                            ? "text-foreground font-semibold"
                            : "text-muted-foreground"
                        )}>
                          {formatDate(emailListDate(latestEmail))}
                        </span>
                      )}
                      {mvMobileRow && !(showPreview && density !== 'extra-compact' && density !== 'compact') && (
                        <MvMobileStar
                          starred={!!hasStarred} flagColor={flagColor}
                          onToggle={onToggleStar ? () => onToggleStar(latestEmail, thread.emails) : undefined}
                          label={tHover('star')}
                        />
                      )}
                    </div>
                  </div>

                  <div data-row-line="" className="mb-1 flex min-w-0 items-center gap-1.5">
                    {showTagChips && tagsBesideSubject && tagIds.length > 0 && (
                        <span className={ROW_TAG_GROUP_CLASS}>
                          {tagIds.map((id) => (
                            <TagBadge key={id} tagId={id} variant={tagVariant} scope={tagScope} className="max-w-[min(12rem,100%)]" />
                          ))}
                        </span>
                    )}
                    {hasReplyDraft && <DraftMarker label={tStatus('draft')} />}
                    <span data-row-part="subject" dir="auto" className={cn(
                      "flex-1 min-w-0 truncate text-sm",
                      hasUnread
                        ? "font-semibold text-foreground"
                        : "font-normal text-foreground/90"
                    )}>
                      <bdi>{subjectSnippet ? <SearchSnippetText snippet={subjectSnippet} /> : (displayText(latestEmail.subject) || tNoSubject)}</bdi>
                    </span>
                    <PluginRowBadges email={latestEmail} />
                    <TeamRowBadges email={latestEmail} />
                  </div>

                  {showPreview && density !== 'extra-compact' && density !== 'compact' && (
                    <div className={cn("flex min-w-0 items-center gap-1", !mvMobileRow && "contents")}>
                      <p data-row-line="" data-row-part="preview" dir="auto" className={cn(
                        "text-sm leading-relaxed text-muted-foreground",
                        mvMobileRow ? "line-clamp-1 min-w-0 flex-1" : density === 'comfortable' ? "line-clamp-2" : "line-clamp-1",
                      )}>
                        {previewSnippet ? <SearchSnippetText snippet={previewSnippet} /> : (trimmedPreview || tEmailViewer('no_preview_available'))}
                      </p>
                      {mvMobileRow && (
                        <MvMobileStar
                          starred={!!hasStarred} flagColor={flagColor}
                          onToggle={onToggleStar ? () => onToggleStar(latestEmail, thread.emails) : undefined}
                          label={tHover('star')}
                        />
                      )}
                    </div>
                  )}
                  <div data-row-line="chips">
                    <RowChips
                      email={latestEmail}
                      loadAttachments={loadAttachments}
                      onOpenAttachment={onOpenAttachment ? (a) => onOpenAttachment(latestEmail, a) : undefined}
                      mountainView={mvMobileRow}
                    />
                  </div>
                </>
              )}
              {actionsOnTextLine && hoverActions}
            </div>
          </div>

          )}

          {/* Hover Quick Actions for thread header */}
          {!actionsOnTextLine && hoverActions && <div role="gridcell">{hoverActions}</div>}
        </div>

        {isExpanded && !isMobile && (
          <div className="bg-muted/20 animate-in slide-in-from-top-2 duration-200">
            {isLoading ? (
              <div role="row" aria-level={2} className="py-4 flex items-center justify-center text-sm text-muted-foreground">
                <div role="gridcell" className="flex items-center">
                  <Loader2 className="w-4 h-4 animate-spin me-2" aria-hidden="true" />
                  {t('loading')}
                </div>
              </div>
            ) : (
              emailsToShow.map((email, index) => (
                // About the newest message the conversation's own row asks (EmailList).
                <AskRow key={email.id} at={email === latestEmail || emailKeyFor(email) === emailKeyFor(latestEmail) ? "" : rowPlace(email)} className="border-b border-border">
                <ThreadEmailItem
                  email={email}
                  selected={emailKeyFor(email) === selectedEmailKey}
                  isLast={index === emailsToShow.length - 1}
                  onClick={() => onEmailSelect(email)}
                  onDoubleClick={onEmailDoubleClick ? () => onEmailDoubleClick(email) : undefined}
                  onContextMenu={onContextMenu}
                  onToggleStar={onToggleStar}
                  onMarkAsRead={onMarkAsRead}
                  onDelete={onDelete}
                  onToggleJunk={currentMailboxRole === 'junk' ? onUndoSpam : onMarkAsSpam}
                  inJunk={currentMailboxRole === 'junk'}
                />
                </AskRow>
              ))
            )}
          </div>
        )}
      </div>
    );
  }
);

ThreadListItemRow.displayName = "ThreadListItemRow";

/**
 * A message or conversation row. In a list the words come from the list's
 * RowTranslatorsProvider; a row drawn on its own makes its own.
 */
export const ThreadListItem = React.forwardRef<HTMLDivElement, ThreadListItemProps>(
  function ThreadListItem(props, ref) {
    return useRowTranslators()
      ? <ThreadListItemRow {...props} ref={ref} />
      : <RowTranslatorsProvider><ThreadListItemRow {...props} ref={ref} /></RowTranslatorsProvider>;
  }
);

ThreadListItem.displayName = "ThreadListItem";

/**
 * Whether two groupings describe the same thread row. The grouping is rebuilt
 * whenever the list or the thread counts change, which hands every row a new
 * `thread` object even when its messages are the very same objects.
 */
function isSameThread(a: ThreadGroup, b: ThreadGroup): boolean {
  if (a === b) return true;
  return a.threadKey === b.threadKey
    && a.threadId === b.threadId
    && a.emailCount === b.emailCount
    && a.latestEmail === b.latestEmail
    && a.hasUnread === b.hasUnread
    && a.hasStarred === b.hasStarred
    && a.hasPinned === b.hasPinned
    && a.hasAttachment === b.hasAttachment
    && a.hasAnswered === b.hasAnswered
    && a.hasForwarded === b.hasForwarded
    && a.emails.length === b.emails.length
    && a.emails.every((email, i) => email === b.emails[i])
    && a.participantNames.length === b.participantNames.length
    && a.participantNames.every((name, i) => name === b.participantNames[i]);
}

/** The open message, if this row draws it; otherwise none of the row's business. */
function openMessageWithin(props: ThreadListItemProps): string | undefined {
  const key = props.selectedEmailKey;
  if (!key) return undefined;
  const drawn = props.thread.emails.some((email) => emailKeyFor(email) === key)
    || (props.expandedEmails?.some((email) => emailKeyFor(email) === key) ?? false);
  return drawn ? key : undefined;
}

/** Props equality for MemoizedThreadListItem. */
export function areThreadRowPropsEqual(prev: ThreadListItemProps, next: ThreadListItemProps): boolean {
  return samePropsExcept(prev, next, {
    thread: (a, b) => isSameThread(a.thread, b.thread),
    selectedEmailKey: (a, b) => openMessageWithin(a) === openMessageWithin(b),
  });
}

/**
 * ThreadListItem for the message list. Opening a message, switching folder or
 * a late thread count re-rendered every row on screen; this one re-renders
 * only when something it draws has changed. Handlers are compared by
 * identity, so the list passes stable ones (see useStableHandlers). The list
 * holds the RowTranslatorsProvider, so its rows skip ThreadListItem's check.
 */
export const MemoizedThreadListItem = React.memo(ThreadListItemRow, areThreadRowPropsEqual);
