"use client";

import type { KeyboardEvent, MutableRefObject, ReactNode, RefObject } from "react";
import type { useTranslations } from "next-intl";
import type { TagScope } from "@/hooks/use-account-tags";
import type { Email } from "@/lib/jmap/types";
import { IconButton } from "@/components/ui/icon-button";
import type { useMessageActionTarget } from "@/components/plugins/plugin-actions";
import { cn } from "@/lib/cn";
import { ArrowLeft, X } from "@/components/icons";
import type { MessageActionOptions, MessageSubmenuKey } from "./message-actions";
import type { useMoveMenu } from "./move-target-list";
import type { useRulesAvailability } from "./rules-menu";
import { ReaderMorePanelBody } from "./reader-more-menu";
import type { ReaderBarAction, ReaderBarActions } from "./reader-bar-actions";

type Translate = ReturnType<typeof useTranslations>;

export interface ReaderPhoneMorePanelProps {
  t: Translate;
  tCommon: Translate;
  tContextMenu: Translate;
  email: Email;
  isMobile: boolean;
  /** Inside a Pro pane: the panel covers the pane, not the viewport. */
  isPaneScoped: boolean;
  isScheduled: boolean;
  moreMenuOpen: boolean;
  setMoreMenuOpen: (open: boolean) => void;
  /** Off until the first open, so the panel doesn't slide out on every message. */
  moreMenuSlideEnabled: boolean;
  moreMenuSub: MessageSubmenuKey | null;
  setMoreMenuSub: (sub: MessageSubmenuKey | null) => void;
  leaveMoreMenuSub: () => void;
  closeMoreMenu: () => void;
  moreMenuId: string;
  mobileMoreRef: RefObject<HTMLDivElement | null>;
  handleMobileMoreKeyDown: (e: KeyboardEvent) => void;
  mobileSubBackRef: RefObject<HTMLButtonElement | null>;
  mobileSubListRef: RefObject<HTMLDivElement | null>;
  moreEntryRefs: MutableRefObject<Record<MessageSubmenuKey, HTMLButtonElement | null>>;
  readerActionOptions: MessageActionOptions;
  moveModel: ReturnType<typeof useMoveMenu>;
  onMoveToMailbox?: (mailboxId: string) => void;
  currentTagIds: string[];
  sortedTagIds: string[];
  tagScope: TagScope | null;
  onSetTag?: (emailId: string, tagId: string | null) => void;
  rulesAvailability: ReturnType<typeof useRulesAvailability>['availability'];
  rulesTarget: ReturnType<typeof useRulesAvailability>['target'];
  readerActionContext: { emailId: string | undefined };
  readerActionTarget: ReturnType<typeof useMessageActionTarget>;
}

/**
 * The phone's More panel: the message's action list in a panel that slides
 * in from the side, with Move, Tag and Rules as views of their own, and its
 * dimmed backdrop. A function rather than a component, as the toolbar: the
 * reader draws it on every render.
 */
export function renderReaderPhoneMorePanel(p: ReaderPhoneMorePanelProps): ReactNode {
  const {
    t, tCommon, tContextMenu, email, isMobile, isPaneScoped, isScheduled, moreMenuOpen, setMoreMenuOpen,
    moreMenuSlideEnabled, moreMenuSub, setMoreMenuSub, leaveMoreMenuSub, closeMoreMenu, moreMenuId, mobileMoreRef,
    handleMobileMoreKeyDown, mobileSubBackRef, mobileSubListRef, moreEntryRefs, readerActionOptions, moveModel,
    onMoveToMailbox, currentTagIds, sortedTagIds, tagScope, onSetTag, rulesAvailability, rulesTarget,
    readerActionContext, readerActionTarget,
  } = p;
  return (
    <>
      {/* Mobile More menu sidebar overlay. Inside a Pro pane both pieces
          anchor to the viewer's relative root with absolute positioning: the
          viewport is desktop-sized there even though the pane is phone-sized,
          so neither viewport-fixed positioning nor the viewport-based
          `sm:hidden` guard can be trusted (they used to leave the More button
          opening an invisible panel in a split pane). */}
      {!isScheduled && isMobile && moreMenuOpen && (
        <div
          className={cn(
            "bg-black/50 z-[60]",
            isPaneScoped ? "absolute inset-0" : "fixed inset-0 sm:hidden",
          )}
          onClick={() => setMoreMenuOpen(false)}
        />
      )}
      {!isScheduled && isMobile && (
        <div
          ref={mobileMoreRef}
          onKeyDown={handleMobileMoreKeyDown}
          id={moreMenuId}
          role="menu"
          /* A sub-view replaces the panel wholesale, so the panel takes its name
             rather than pretending the top level is still on screen. */
          aria-label={moreMenuSub === 'move' ? t('move_to') : moreMenuSub === 'tag' ? t('tag') : moreMenuSub === 'rules' ? tContextMenu('rules.title') : t('more_actions')}
          /* The panel is only slid off-screen, so without `inert` every action in
             it stays permanently exposed to screen readers - and lands near the
             top of the reading order, far from the toolbar it belongs to (#720). */
          inert={!moreMenuOpen}
          className={cn(
          "bg-background border-s border-border z-[70]",
          isPaneScoped ? "absolute inset-y-0 end-0 w-72" : "fixed inset-y-0 end-0 w-72 sm:hidden",
          "transform",
          moreMenuSlideEnabled && "transition-transform duration-300 ease-in-out",
          "flex flex-col",
          moreMenuOpen ? "translate-x-0" : "translate-x-full rtl:-translate-x-full"
        )}>
          {/* The fixed panel spans the full viewport height, so in the iOS PWA
              its header would sit under the status bar without the safe-area
              inset (same treatment as the preview modals). (#936) */}
          <div className={cn(
            "flex items-center justify-between px-4 border-b border-border",
            isPaneScoped ? "py-3" : "pb-3 pt-[calc(0.75rem+var(--app-top-inset))]"
          )}>
            {moreMenuSub ? (
              <button
                ref={mobileSubBackRef}
                role="menuitem"
                onClick={leaveMoreMenuSub}
                className="flex items-center gap-1 -ms-2 px-2 py-1 rounded hover:bg-muted text-sm font-semibold text-foreground"
              >
                <ArrowLeft className="w-5 h-5" />
                {moreMenuSub === 'move' ? t('move_to') : moreMenuSub === 'rules' ? tContextMenu('rules.title') : t('tag')}
              </button>
            ) : (
              <span className="text-sm font-semibold text-foreground">{t('more_actions')}</span>
            )}
            <IconButton
              size="icon-lg"
              role="menuitem"
              label={tCommon('close')}
              data-testid="more-panel-close"
              onClick={() => { setMoreMenuOpen(false); setMoreMenuSub(null); }}
              className="-me-2"
            >
              <X className="w-5 h-5" />
            </IconButton>
          </div>
          <div ref={mobileSubListRef} className="flex-1 overflow-y-auto py-2">
            {/* Mounted from the first open on, so it doesn't cost a message
                open and the panel isn't empty while it slides out. */}
            {moreMenuSlideEnabled && (
              <ReaderMorePanelBody
                options={readerActionOptions}
                sub={moreMenuSub}
                openSub={setMoreMenuSub}
                close={closeMoreMenu}
                entryRefs={moreEntryRefs}
                moveModel={moveModel}
                onMoveToMailbox={onMoveToMailbox}
                currentTagIds={currentTagIds}
                sortedTagIds={sortedTagIds}
                tagScope={tagScope}
                onToggleTag={(tagId) => onSetTag?.(email.id, tagId)}
                rulesTarget={rulesAvailability === 'available' ? rulesTarget ?? null : null}
                pluginContext={readerActionContext}
                pluginTarget={readerActionTarget}
              />
            )}
          </div>
        </div>
      )}
    </>
  );
}

/** One button of the phone's bottom bar. */
const PHONE_BAR_BUTTON = "flex flex-col items-center justify-center gap-1 py-2 px-1 min-h-[44px] grow shrink-0 basis-[64px] min-w-0";
const PHONE_BAR_LABEL = "text-[0.625rem] font-medium leading-tight truncate max-w-full";

/** Previous or next on the phone's bottom bar: there, greyed, when there is none. */
function pagingButton({ icon: Icon, label, title, run }: ReaderBarAction) {
  return (
    <button
      onClick={run}
      disabled={!run}
      className={cn(
        `${PHONE_BAR_BUTTON} transition-colors duration-150`,
        run ? "text-muted-foreground active:text-foreground" : "text-muted-foreground/30"
      )}
      aria-label={title}
    >
      <Icon className="w-5 h-5" />
      <span className={PHONE_BAR_LABEL}>{label}</span>
    </button>
  );
}

/**
 * The phone's bottom bar: previous, the answers (or Edit on a draft), next.
 * Pane-scoped inside a Pro pane (the viewport `sm:hidden` guard would
 * otherwise hide it there, and `fixed` would span the whole app instead of
 * the pane).
 */
export function renderReaderPhoneBar({ barActions, isDraft, isPaneScoped, bottomBarRef }: {
  barActions: ReaderBarActions;
  isDraft: boolean;
  isPaneScoped: boolean;
  /** Toasts sit above the bar. */
  bottomBarRef: (el: HTMLElement | null) => void;
}) {
  const { replies, editDraft, previous, next } = barActions;
  return (
    <nav ref={bottomBarRef} data-plugin-list-avoid="" className={cn(
      "z-50 bg-background border-t border-border overflow-hidden pb-[calc(env(safe-area-inset-bottom)/2)]",
      isPaneScoped ? "absolute bottom-0 inset-x-0" : "fixed bottom-0 inset-x-0 sm:hidden",
    )}>
      <div className="flex items-center overflow-x-auto mobile-scroll-hidden">
        {pagingButton(previous)}
        {isDraft && editDraft ? (
          <button
            onClick={editDraft.run}
            className={`${PHONE_BAR_BUTTON} text-primary active:text-primary/80 transition-colors duration-150`}
            aria-label={editDraft.title}
          >
            <editDraft.icon className="w-5 h-5" />
            <span className={PHONE_BAR_LABEL}>{editDraft.label}</span>
          </button>
        ) : replies.map(({ key, icon: Icon, label, run }) => (
          <button
            key={key}
            onClick={run}
            className={`${PHONE_BAR_BUTTON} text-muted-foreground active:text-foreground transition-colors duration-150`}
            {...(key === 'extra:team_note' ? { 'data-team-note-bar': '' } : {})}
          >
            <Icon className="w-5 h-5" />
            <span className={PHONE_BAR_LABEL}>{label}</span>
          </button>
        ))}
        {pagingButton(next)}
      </div>
    </nav>
  );
}
