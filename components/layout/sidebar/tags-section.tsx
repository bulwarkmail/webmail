"use client";

import type { KeywordNode } from "@/lib/keyword-nesting";
import { SidebarSectionHeader } from "@/components/layout/sidebar/section-header";
import { ShowAllTagsRow, TagItem } from "@/components/layout/sidebar/tags";

/**
 * The Tags section of the folder list: its header, the visible tags (nested
 * when the user nests them) and "Show all" when some are hidden. Under
 * Mountain View the tags continue the "Labels" list without a header.
 */
export function SidebarTagsSection({
  shown, mvFlat, label, settingsTitle, expanded, onToggle, onSettings, isCollapsed, tree, selectedKeyword,
  expandedTags, onTagSelect, onToggleTagExpand, tagCounts, colorful, hiddenTagCount, showAllTags, onToggleShowAll,
}: {
  shown: boolean;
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
  if (!shown) return null;
  return (
    <div data-tour="keyword-tags">
      {/* Under Mountain View the tags continue the "Labels" list. */}
      {!mvFlat && (
        <SidebarSectionHeader
          label={label}
          expanded={expanded}
          onToggle={onToggle}
          onSettings={onSettings}
          settingsTitle={settingsTitle}
          isCollapsed={isCollapsed}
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
