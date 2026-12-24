"use client";

import { useTranslations } from "next-intl";
import { BellRinging, ChevronDown, ChevronUp, Eye, EyeOff, Settings } from "@/components/icons";
import { ContextMenu, ContextMenuCheckItem, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { useContextMenu } from "@/hooks/use-context-menu";
import { usePolicyStore } from "@/stores/policy-store";
import { getKeywordVisibility, type KeywordVisibility } from "@/stores/settings-keywords";
import { useSettingsStore } from "@/stores/settings-store";
import type { KeywordNode } from "@/lib/keyword-nesting";
import { SidebarSectionHeader } from "@/components/layout/sidebar/section-header";
import { ShowAllTagsRow, TagItem } from "@/components/layout/sidebar/tags";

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
  // A tag's id, or null for the heading.
  const menu = useContextMenu<string | null>();
  const locked = usePolicyStore((s) => s.isSettingLocked("emailKeywords"));
  const tag = useSettingsStore((s) => s.emailKeywords.find((keyword) => keyword.id === menu.contextMenu.data));
  const pick = (run: () => void) => () => { menu.closeContextMenu(); run(); };
  const ToggleIcon = showAllTags ? ChevronUp : ChevronDown;
  return (
    <div data-tour="keyword-tags">
      <ContextMenu ref={menu.menuRef} isOpen={menu.contextMenu.isOpen} position={menu.contextMenu.position} onClose={menu.closeContextMenu} label={tag?.label ?? label}>
        {tag && (
          <>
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
