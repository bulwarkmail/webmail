"use client";

import { Mailbox } from "@/lib/jmap/types";
import { type UseContextMenuReturn } from "@/hooks/use-context-menu";
import { EmailContextMenu } from "./email-context-menu";
import { useMessageActionList, type MessageActionOptions, type MessageSubmenuKey } from "./message-actions";
import { useCopyToAccount } from "@/hooks/use-message-file-actions";
import { cn } from "@/lib/cn";
import { buildMoveMenu, type MoveMenuModel } from "@/lib/move-menu";
import { TagPicker } from "./tag-picker";
import { useKeywordFormat } from "@/hooks/use-keyword-format";
import { type TagScope } from "@/hooks/use-account-tags";
import { MoveFolderList, moveMenuIsEmpty } from "./move-target-list";
import {
  ChevronRight,
} from "@/components/icons";
import { useLocale } from "next-intl";
import { type MessageActionTarget } from "@/components/plugins/plugin-actions";
import { PluginPanelEntries } from "./reader-plugin-surfaces";
import { ReaderPanelPhoneEntries, useReaderPanelPhoneProps } from "./plugin-detail-panel";
import { RulesPanel } from "./rules-menu";
import type { QuickRuleTarget } from "@/lib/filters/quick-rule-target";

interface ReaderMoreMenuProps {
  menu: UseContextMenuReturn<null>;
  /** The short menu a row has, the rest one level down, instead of the ⋮'s whole list. */
  asRow?: boolean;
  options: MessageActionOptions;
  label: string;
  mailboxes: Mailbox[];
  /** Whose folders `mailboxes` are, when not the active login's. */
  moveHeading?: string;
  selectedMailbox: string;
  onMoveToMailbox?: (mailboxId: string) => void;
  onSetTag?: (tagId: string | null) => void;
  /** The plugin buttons that gave way on the toolbar, as entries of the menu. */
  pluginEntries?: React.ReactNode;
}

/** The reader's ⋮ on a desktop: the row's context menu, anchored to the button (R6). */
export function ReaderMoreMenu({ menu, asRow = false, options, label, mailboxes, moveHeading, selectedMailbox, onMoveToMailbox, onSetTag, pluginEntries }: ReaderMoreMenuProps) {
  const { email } = options;
  const { ownTarget, copyTargets, copyToAccount } = useCopyToAccount(email, true);
  return (
    <EmailContextMenu
      email={email}
      position={menu.contextMenu.position}
      isOpen
      onClose={menu.closeContextMenu}
      menuRef={menu.menuRef}
      label={label}
      mailboxes={mailboxes}
      moveHeading={moveHeading}
      moveUnavailableHint={options.moveUnavailableHint}
      selectedMailbox={selectedMailbox}
      currentMailboxRole={options.currentMailboxRole}
      onReply={options.onReply}
      onReplyAll={options.onReplyAll}
      onReplyWithAttachments={options.onReplyWithAttachments}
      onForward={options.onForward}
      onForwardAsAttachment={options.onForwardAsAttachment}
      onEditDraft={options.onEditDraft}
      onEditAsNew={options.onEditAsNew}
      onArchive={options.onArchive}
      onMoveToInbox={options.onMoveToInbox}
      onDelete={options.onDelete}
      onDeleteConversation={options.onDeleteConversation}
      onMoveConversation={options.onMoveConversation}
      onMarkAsRead={options.onMarkAsRead}
      onToggleStar={options.onToggleStar}
      onTogglePinned={options.onTogglePinned}
      onRemoveFromFolder={options.onRemoveFromFolder}
      onMarkAsSpam={options.onMarkAsSpam}
      onUndoSpam={options.onUndoSpam}
      onMoveToMailbox={options.canMove ? onMoveToMailbox : undefined}
      onSetTag={onSetTag}
      copyTargets={copyTargets}
      copyOwn={ownTarget}
      onCopyToAccount={(accountId, mailboxId) => void copyToAccount([email], accountId, mailboxId)}
      onExport={options.onExport}
      onPrint={options.onPrint}
      onViewSource={options.onViewSource}
      onOpenInWindow={options.onOpenInWindow}
      omit={options.omit}
      views={options.views}
      // A row's menu brings the team's actions itself.
      extras={asRow ? options.extras?.filter((entry) => entry.kind !== "separator" && entry.key === "extra:team_note") : options.extras}
      rowMenu={asRow}
      rowPlugins={false}
      extraEntries={pluginEntries}
    />
  );
}

const PANEL_ROW_CLASS = "w-full px-4 py-3 min-h-[44px] text-sm text-start hover:bg-muted text-foreground flex items-center gap-3 disabled:opacity-50";

interface ReaderMorePanelBodyProps {
  options: MessageActionOptions;
  sub: MessageSubmenuKey | null;
  openSub: (sub: MessageSubmenuKey) => void;
  close: () => void;
  entryRefs: React.MutableRefObject<Record<MessageSubmenuKey, HTMLButtonElement | null>>;
  moveModel: MoveMenuModel;
  onMoveToMailbox?: (mailboxId: string) => void;
  currentTagIds: string[];
  sortedTagIds: string[];
  /** The message's account when it has shared tags (useEmailTagScope). */
  tagScope: TagScope | null;
  onToggleTag: (tagId: string) => void;
  /** Where filter rules go; null hides Rules (shared account, no Sieve). */
  rulesTarget: QuickRuleTarget | null;
  pluginContext: Record<string, unknown>;
  /** The message the plugin entries are about (useMessageActionTarget). */
  pluginTarget: MessageActionTarget;
}

/**
 * The phone's More panel: the message's action list (R6) as 44px rows, its
 * submenus as sub-views of the panel (#779).
 */
export function ReaderMorePanelBody({
  options,
  sub,
  openSub,
  close,
  entryRefs,
  moveModel,
  onMoveToMailbox,
  currentTagIds,
  sortedTagIds,
  tagScope,
  onToggleTag,
  rulesTarget,
  pluginContext,
  pluginTarget,
}: ReaderMorePanelBodyProps) {
  const { email } = options;
  const locale = useLocale();
  const { tagColor } = useKeywordFormat(tagScope);
  const readerPanelProps = useReaderPanelPhoneProps();
  const { ownTarget, copyTargets, copyToAccount } = useCopyToAccount(email, true);
  // A copy into the message's own login: the folders Move offers (#1888).
  const ownCopy = ownTarget && !moveMenuIsEmpty(moveModel) ? ownTarget : null;
  const entries = useMessageActionList({
    ...options,
    canCopyToAccount: !!ownCopy || copyTargets.length > 0,
    rules: !!rulesTarget,
  });

  if (sub === 'move') {
    return !moveMenuIsEmpty(moveModel) && onMoveToMailbox ? (
      <MoveFolderList
        variant="panel"
        model={moveModel}
        onPick={(mailboxId) => { onMoveToMailbox(mailboxId); close(); }}
      />
    ) : null;
  }
  if (sub === 'copy_to_account') {
    return (
      <>
        {ownCopy && (
          <div>
            {copyTargets.length > 0 && (
              <div className="px-4 pt-3 pb-1 text-xs font-medium text-muted-foreground truncate" title={ownCopy.label}>{ownCopy.label}</div>
            )}
            <MoveFolderList
              variant="panel"
              noRecent
              model={moveModel}
              testIdPrefix="copy-to-folder:"
              onPick={(mailboxId) => { void copyToAccount([email], ownCopy.accountId, mailboxId); close(); }}
            />
          </div>
        )}
        {copyTargets.map((target) => {
          const model = buildMoveMenu(target.mailboxes.filter((m) => !m.isShared), { locale });
          return (
            <div key={target.accountId}>
              <div className="px-4 pt-3 pb-1 text-xs font-medium text-muted-foreground truncate" title={target.label}>{target.label}</div>
              <MoveFolderList
                variant="panel"
                noRecent
                model={model}
                testIdPrefix={`copy-to:${target.accountId}:`}
                onPick={(mailboxId) => { void copyToAccount([email], target.accountId, mailboxId); close(); }}
              />
            </div>
          );
        })}
      </>
    );
  }
  if (sub === 'tag') {
    return <TagPicker touch selectedIds={currentTagIds} onToggle={onToggleTag} scope={tagScope} />;
  }
  if (sub === 'rules') {
    return rulesTarget ? <RulesPanel email={email} target={rulesTarget} variant="mobile" onDone={close} /> : null;
  }

  return (
    <>
      {entries.map((entry, index) => {
        if (entry.kind === 'separator') return <div key={`sep-${index}`} className="h-px bg-border my-1" role="separator" />;
        const Icon = entry.icon;
        if (entry.kind === 'submenu') {
          return (
            <button
              key={entry.key}
              ref={(el) => { entryRefs.current[entry.key] = el; }}
              role="menuitem"
              aria-haspopup="menu"
              data-testid={entry.key === 'rules' ? 'viewer-rules' : `panel-${entry.key}`}
              onClick={() => openSub(entry.key)}
              disabled={entry.disabled}
              className={cn(PANEL_ROW_CLASS, entry.disabled && "opacity-50")}
            >
              <Icon className="w-5 h-5" />
              <span className="flex-1">
                {entry.label}
                {entry.hint && <span className="block text-xs text-muted-foreground">{entry.hint}</span>}
              </span>
              {entry.key === 'tag' && currentTagIds.length > 0 && (
                <span className="flex -space-x-1 me-1" aria-hidden>
                  {sortedTagIds.slice(0, 3).map((tagId) => (
                    <span key={tagId} className={cn("w-3 h-3 rounded-full border border-background", tagColor(tagId).dot)} />
                  ))}
                </span>
              )}
              <ChevronRight className="w-4 h-4 text-muted-foreground" />
            </button>
          );
        }
        return (
          <button
            key={entry.key}
            role="menuitem"
            disabled={entry.disabled}
            data-testid={`panel-${entry.key}`}
            onClick={() => { entry.run(); close(); }}
            className={cn(PANEL_ROW_CLASS, entry.destructive && "text-destructive")}
          >
            <Icon className="w-5 h-5" />
            {entry.label}
          </button>
        );
      })}
      <PluginPanelEntries
        surface="reader-actions"
        context={pluginContext}
        target={pluginTarget}
        mailboxRole={options.currentMailboxRole ?? null}
        onRan={close}
      />
      {/* Plugins' panels beside the message, which open over the screen here. */}
      {readerPanelProps && <ReaderPanelPhoneEntries props={readerPanelProps} onRan={close} />}
    </>
  );
}
