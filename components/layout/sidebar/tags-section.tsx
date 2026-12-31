"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { BellRinging, ChevronDown, ChevronUp, CursorText, Eye, EyeOff, Palette, Settings } from "@/components/icons";
import { ContextMenu, ContextMenuCheckItem, ContextMenuItem, ContextMenuSeparator, ContextMenuSubMenu } from "@/components/ui/context-menu";
import { PromptDialog } from "@/components/ui/prompt-dialog";
import { useConnectionState } from "@/hooks/use-connection-state";
import { useContextMenu } from "@/hooks/use-context-menu";
import { cn } from "@/lib/cn";
import {
  getParentKeywordId,
  hasChildKeywords,
  isKeywordNameTaken,
  MAX_KEYWORD_ID_LENGTH,
  type KeywordNode,
} from "@/lib/keyword-nesting";
import { personalTagId, saveTagEdit } from "@/lib/rename-tag";
import { useAuthStore } from "@/stores/auth-store";
import { usePolicyStore } from "@/stores/policy-store";
import { getKeywordVisibility, KEYWORD_PALETTE, KEYWORD_PALETTE_ROWS, type KeywordDefinition, type KeywordVisibility } from "@/stores/settings-keywords";
import { useSettingsStore } from "@/stores/settings-store";
import { toast } from "@/stores/toast-store";
import { SidebarSectionHeader } from "@/components/layout/sidebar/section-header";
import { ShowAllTagsRow, TagItem, type TagRenameHandlers } from "@/components/layout/sidebar/tags";

const VISIBILITY: { value: KeywordVisibility; icon: typeof Eye }[] = [
  { value: "show", icon: Eye },
  { value: "unread", icon: BellRinging },
  { value: "hide", icon: EyeOff },
];

/**
 * The Tags section of the folder list: its header, the visible tags (nested
 * when the user nests them) and "Show all" when some are hidden. Under
 * Mountain View the tags continue the "Labels" list without a header.
 */
export function SidebarTagsSection({
  mvFlat, label, settingsTitle, expanded, onToggle, onSettings, isCollapsed, tree, selectedKeyword,
  expandedTags, onTagSelect, onToggleTagExpand, tagCounts, colorful, hiddenTagCount, showAllTags, onToggleShowAll,
}: {
  /** Mountain View's flat list of labels. */
  mvFlat: boolean;
  label: string;
  settingsTitle: string;
  expanded: boolean;
  onToggle: () => void;
  onSettings: () => void;
  isCollapsed: boolean;
  tree: KeywordNode[];
  selectedKeyword: string | null;
  expandedTags: Set<string>;
  onTagSelect?: (keywordId: string | null, accountId?: string | null) => void;
  onToggleTagExpand: (keywordId: string) => void;
  tagCounts: Record<string, { total: number; unread: number }>;
  colorful: boolean;
  hiddenTagCount: number;
  showAllTags: boolean;
  onToggleShowAll: () => void;
}) {
  const t = useTranslations("sidebar");
  const tKeywords = useTranslations("settings.keywords");
  const tMailbox = useTranslations("mailbox_context_menu");
  // A tag's id, or null for the heading.
  const menu = useContextMenu<string | null>();
  const locked = usePolicyStore((s) => s.isSettingLocked("emailKeywords"));
  const { offline } = useConnectionState();
  const client = useAuthStore((s) => s.client);
  const emailKeywords = useSettingsStore((s) => s.emailKeywords);
  const tag = emailKeywords.find((keyword) => keyword.id === menu.contextMenu.data);
  const tagHasChildren = !!tag && hasChildKeywords(tag.id, emailKeywords);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const renamingTag = renamingId ? emailKeywords.find((keyword) => keyword.id === renamingId) ?? null : null;

  const validateRename = (target: KeywordDefinition, name: string): string | null => {
    const parentId = getParentKeywordId(target.id);
    if (isKeywordNameTaken(emailKeywords, parentId, name, target.id)) return tKeywords("name_exists");
    const nextId = personalTagId(client, parentId, name, emailKeywords.map((k) => k.id), target);
    if (nextId.length > MAX_KEYWORD_ID_LENGTH && nextId !== target.id) {
      return tKeywords("too_long", { max: MAX_KEYWORD_ID_LENGTH });
    }
    return null;
  };

  const commitRename = async (target: KeywordDefinition, name: string): Promise<{ error: string | null; nextId: string }> => {
    const parentId = getParentKeywordId(target.id);
    const nextId = personalTagId(client, parentId, name, emailKeywords.map((k) => k.id), target);
    const next: KeywordDefinition = { ...target, id: nextId, label: name };
    const result = await saveTagEdit(client, target.id, next);
    if (result.migrationFailed) return { error: tKeywords("migration_error"), nextId: target.id };
    if (result.partialMigration || result.sweepFailed) toast.warning(tKeywords("migration_error"));
    if (result.filtersFailed) toast.warning(tKeywords("filters_migration_error"));
    return { error: null, nextId };
  };

  const renameHandlers: TagRenameHandlers | undefined = renamingTag && !isCollapsed
    ? {
        tagId: renamingTag.id,
        label: tKeywords("edit_tag", { name: renamingTag.label }),
        placeholder: tKeywords("label_placeholder"),
        validate: (name) => validateRename(renamingTag, name),
        onSave: (name) => commitRename(renamingTag, name),
        onClose: () => setRenamingId(null),
      }
    : undefined;

  const pick = (run: () => void) => () => { menu.closeContextMenu(); run(); };
  const ToggleIcon = showAllTags ? ChevronUp : ChevronDown;
  return (
    <div data-tour="keyword-tags">
      <ContextMenu ref={menu.menuRef} isOpen={menu.contextMenu.isOpen} position={menu.contextMenu.position} onClose={menu.closeContextMenu} label={tag?.label ?? label}>
        {tag && (
          <>
            <ContextMenuItem
              icon={CursorText}
              label={tMailbox("rename")}
              title={tagHasChildren ? tKeywords("has_children_locked") : undefined}
              disabled={locked || offline || tagHasChildren}
              onClick={pick(() => setRenamingId(tag.id))}
              testId="tag-rename"
            />
            <ContextMenuSubMenu
              icon={Palette}
              label={tKeywords("color_field")}
              disabled={locked}
              testId="tag-color"
            >
              <div className="p-2 space-y-1.5" role="group" aria-label={tKeywords("color_field")}>
                {KEYWORD_PALETTE_ROWS.map((row, rowIndex) => (
                  <div key={rowIndex} data-menu-icon-row="" className="flex gap-1">
                    {row.map((colorKey) => (
                      <button
                        key={colorKey}
                        type="button"
                        role="menuitemradio"
                        aria-checked={tag.color === colorKey}
                        aria-label={colorKey}
                        data-testid={`tag-color-${colorKey}`}
                        onClick={pick(() => useSettingsStore.getState().updateKeyword(tag.id, { color: colorKey }))}
                        className={cn(
                          "w-5 h-5 rounded-full transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                          KEYWORD_PALETTE[colorKey].dot,
                          tag.color === colorKey && "ring-2 ring-offset-1 ring-offset-background ring-foreground",
                        )}
                      />
                    ))}
                  </div>
                ))}
              </div>
            </ContextMenuSubMenu>
            <ContextMenuSeparator />
            {VISIBILITY.map(({ value, icon }) => (
              <ContextMenuCheckItem
                key={value}
                kind="radio"
                icon={icon}
                label={tKeywords(`visibility.${value}`)}
                checked={getKeywordVisibility(tag) === value}
                disabled={locked}
                onClick={pick(() => useSettingsStore.getState().updateKeyword(tag.id, { visibility: value }))}
                testId={`tag-visibility-${value}`}
              />
            ))}
            <ContextMenuSeparator />
          </>
        )}
        {(hiddenTagCount > 0 || showAllTags) && (
          <ContextMenuItem icon={ToggleIcon} label={showAllTags ? t("show_fewer_tags") : t("show_all_tags", { count: hiddenTagCount })} onClick={pick(onToggleShowAll)} />
        )}
        <ContextMenuItem icon={Settings} label={settingsTitle} onClick={pick(onSettings)} />
      </ContextMenu>
      {renamingTag && isCollapsed && (
        <PromptDialog
          isOpen
          title={tKeywords("edit_tag", { name: renamingTag.label })}
          placeholder={tKeywords("label_placeholder")}
          defaultValue={renamingTag.label}
          confirmText={tMailbox("rename_confirm")}
          validate={(name) => validateRename(renamingTag, name)}
          onSubmit={(name) => {
            void commitRename(renamingTag, name).then(({ error }) => {
              if (error) toast.error(error);
            });
          }}
          onClose={() => setRenamingId(null)}
        />
      )}
      {/* Under Mountain View the tags continue the "Labels" list. */}
      {!mvFlat && (
        <SidebarSectionHeader
          label={label}
          expanded={expanded}
          onToggle={onToggle}
          onSettings={onSettings}
          settingsTitle={settingsTitle}
          isCollapsed={isCollapsed}
          // With all tags shown the settings alone would be in it: the folder list's own menu opens then.
          onContextMenu={hiddenTagCount > 0 || showAllTags ? (e) => menu.openContextMenu(e, null) : undefined}
        />
      )}
      {((expanded && !isCollapsed) || isCollapsed || mvFlat) && (
        <>
          {tree.map((node) => (
            <TagItem
              key={node.id}
              node={node}
              selectedKeyword={selectedKeyword}
              expandedTags={expandedTags}
              isCollapsed={isCollapsed}
              onTagSelect={onTagSelect}
              onToggleExpand={onToggleTagExpand}
              tagCounts={tagCounts}
              colorful={colorful}
              onContextMenu={menu.openContextMenu}
              rename={renameHandlers}
            />
          ))}
          {(hiddenTagCount > 0 || showAllTags) && (
            <ShowAllTagsRow
              hiddenCount={hiddenTagCount}
              showAll={showAllTags}
              onToggle={onToggleShowAll}
              isCollapsed={isCollapsed}
            />
          )}
        </>
      )}
    </div>
  );
}
