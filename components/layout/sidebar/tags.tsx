"use client";

import { memo, useState, useEffect, useMemo, useCallback, useRef } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import {
  ChevronDown,
  Tag,
} from "@/components/icons";
import { InlineNameField } from "@/components/ui/inline-name-field";
import { sidebarIconStart } from "@/components/layout/sidebar/sidebar-look";
import { cn } from "@/lib/cn";
import {
  buildKeywordTree,
  type KeywordNode,
} from "@/lib/keyword-nesting";
import { useKeywordFormat } from "@/hooks/use-keyword-format";
import { TagScopeContext, useAccountTags } from "@/hooks/use-account-tags";
import { useDragDropContext } from "@/contexts/drag-drop-context";
import { useTagDrop } from "@/hooks/use-tag-drop";
import { useAuthStore } from "@/stores/auth-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useEmailStore } from "@/stores/email-store";
import { buildTagViewAccountClients } from "@/stores/email/account-clients";
import { countsGivenBefore } from "@/lib/jmap/tag-counts";
import { samePropsExcept, selectionWithin } from "@/lib/props-equal";
import { trashAndJunkIds } from "@/lib/unified-mailbox";
import { toast } from "@/stores/toast-store";
import { buildSettingsPath } from "@/lib/deep-links";
import { SidebarRow } from "@/components/layout/sidebar/sidebar-row";
import { SidebarSectionHeader } from "@/components/layout/sidebar/section-header";

export function ShowAllTagsRow({
  hiddenCount,
  showAll,
  onToggle,
  isCollapsed,
}: {
  hiddenCount: number;
  showAll: boolean;
  onToggle: () => void;
  isCollapsed: boolean;
}) {
  const t = useTranslations('sidebar');

  return (
    <SidebarRow
      icon={<ChevronDown className="w-4 h-4 text-muted-foreground" />}
      label={showAll ? t('show_fewer_tags') : t('show_all_tags', { count: hiddenCount })}
      depth={0}
      onClick={onToggle}
      isCollapsed={isCollapsed}
    />
  );
}

/** See sameTreeItemProps: the selected tag matters only to its own branch. */
function sameTagItemProps(a: TagItemProps, b: TagItemProps): boolean {
  return samePropsExcept(a, b, { selectedKeyword: sameSelection });
}

const sameSelection = (a: TagItemProps, b: TagItemProps) =>
  selectionWithin(a.node, a.selectedKeyword) === selectionWithin(b.node, b.selectedKeyword);

export interface TagRenameHandlers {
  tagId: string;
  label: string;
  placeholder: string;
  validate: (name: string) => string | null;
  onSave: (name: string) => Promise<{ error: string | null; nextId: string }>;
  onClose: () => void;
}

interface TagItemProps {
  node: KeywordNode;
  selectedKeyword: string | null;
  expandedTags: Set<string>;
  isCollapsed: boolean;
  onTagSelect?: (keywordId: string | null, accountId?: string | null) => void;
  onToggleExpand: (keywordId: string) => void;
  tagCounts: Record<string, { total: number; unread: number }>;
  colorful: boolean;
  /** The menu of a tag of the user's own; the tags of a shared account have none. */
  onContextMenu?: (event: React.MouseEvent, tagId: string) => void;
  /** Inline rename state when a tag is being renamed from its context menu. */
  rename?: TagRenameHandlers;
}

export const TagItem = memo(TagItemRow, sameTagItemProps);

function TagItemRow({
  node,
  selectedKeyword,
  expandedTags,
  isCollapsed,
  onTagSelect,
  onToggleExpand,
  tagCounts,
  colorful,
  onContextMenu,
  rename,
}: TagItemProps) {
  const t = useTranslations('notifications');
  const focusIdRef = useRef(node.id);
  focusIdRef.current = node.id;
  const { tagNameCandidates, tagColor } = useKeywordFormat();
  const palette = tagColor(node.id);
  const hasChildren = node.children.length > 0;
  const isExpanded = expandedTags.has(node.id);
  const isSelected = selectedKeyword === node.id;
  // Nested rows are placed by their indentation, so they show their own name.
  // A root spells out its path, which matters when an intermediate tag is
  // missing from this client's settings and the row would otherwise read as a
  // bare leaf name.
  const labelCandidates = node.depth === 0 ? tagNameCandidates(node.id) : [node.label];
  const label = labelCandidates[0];
  // Toasts have the room for the whole thing, and no indentation to lean on,
  // so they always spell out the full path - otherwise two leaves with the
  // same name in different branches (e.g. "Personal/Receipts" and
  // "Work/Receipts") would read as the same tag.
  const fullLabel = tagNameCandidates(node.id)[0];
  const { isDragging: globalDragging } = useDragDropContext();
  const { dropHandlers, isValidDropTarget } = useTagDrop({
    tagId: node.id,
    onSuccess: (count) => {
      if (count === 1) {
        toast.success(t('email_tagged'), fullLabel);
      } else {
        toast.success(t('emails_tagged', { count }), fullLabel);
      }
    },
    onError: () => {
      toast.error(t('tag_failed'), fullLabel);
    },
  });

  const tagIcon = colorful ? (
    <Tag className={cn("w-4 h-4 flex-shrink-0", palette.icon)} fill="currentColor" />
  ) : (
    <span className={cn("block w-3 h-3 rounded-full", palette.dot)} />
  );

  const isRenaming = rename?.tagId === node.id && !isCollapsed;

  return (
    <>
      {isRenaming && rename ? (
        <InlineNameField
          label={rename.label}
          placeholder={rename.placeholder}
          defaultValue={node.label}
          validate={rename.validate}
          onSave={async (name) => {
            const { error, nextId } = await rename.onSave(name);
            focusIdRef.current = nextId;
            return error;
          }}
          onClose={rename.onClose}
          icon={tagIcon}
          indent={sidebarIconStart(node.depth)}
          returnFocusTo={() => document.querySelector<HTMLElement>(
            `[data-tour="keyword-tags"] [data-rail-key="${CSS.escape(`tag:${focusIdRef.current}`)}"] > button`,
          ) ?? Array.from(document.querySelectorAll<HTMLElement>(
            `[data-rail-key="${CSS.escape(`tag:${focusIdRef.current}`)}"] > button`,
          )).find((el) => !el.closest('[data-testid="shared-account-tags"]'))}
          testId="tag-name-field"
        />
      ) : (
        <SidebarRow
          icon={tagIcon}
          label={label}
          labelCandidates={labelCandidates}
          depth={node.depth}
          isSelected={isSelected}
          unread={tagCounts[node.id]?.unread ?? 0}
          total={tagCounts[node.id]?.total ?? 0}
          onClick={() => onTagSelect?.(isSelected ? null : node.id)}
          hasChildren={hasChildren}
          isExpanded={isExpanded}
          onExpandToggle={() => onToggleExpand(node.id)}
          isCollapsed={isCollapsed}
          dropHandlers={globalDragging ? (dropHandlers as Record<string, unknown>) : undefined}
          isValidDropTarget={isValidDropTarget}
          railKey={`tag:${node.id}`}
          onContextMenu={onContextMenu ? (e) => onContextMenu(e, node.id) : undefined}
        />
      )}

      {hasChildren && isExpanded && !isCollapsed && node.children.map((child) => (
        <TagItem
          key={child.id}
          node={child}
          selectedKeyword={selectedKeyword}
          expandedTags={expandedTags}
          isCollapsed={isCollapsed}
          onTagSelect={onTagSelect}
          onToggleExpand={onToggleExpand}
          tagCounts={tagCounts}
          colorful={colorful}
          onContextMenu={onContextMenu}
          rename={rename}
        />
      ))}
    </>
  );
}

type TagCounts = Record<string, { total: number; unread: number }>;
const NO_TAG_COUNTS: TagCounts = {};

/**
 * Counts of a group account's shared tags in that account only, outside
 * Trash and Junk like the tag view. Asked again whenever the sidebar's own
 * tag counts are (every mail change), and when the tags change.
 */
function useSharedTagCounts(accountId: string, ids: string[], enabled: boolean): TagCounts {
  const client = useAuthStore((s) => s.client);
  const refresh = useEmailStore((s) => s.tagCounts);
  const idsKey = ids.join('\n');
  const [counts, setCounts] = useState<TagCounts>(NO_TAG_COUNTS);
  useEffect(() => {
    if (!enabled || !client || !idsKey) return;
    const account = buildTagViewAccountClients(useEmailStore.getState, client).find((a) => a.jmapAccountId === accountId);
    if (!account) return;
    let cancelled = false;
    client.getTagCounts(idsKey.split('\n'), accountId, trashAndJunkIds(account))
      .then((next) => { if (!cancelled) setCounts(next); })
      // What did arrive is used; the other rows keep their count.
      .catch((error: unknown) => { if (!cancelled) setCounts((last) => ({ ...last, ...countsGivenBefore(error) })); });
    return () => { cancelled = true; };
  }, [client, accountId, idsKey, refresh, enabled]);
  return counts;
}

/**
 * The tags of a group account, under its folders in the Shared section: the
 * shared definitions plus the tags found on its messages (useAccountTags),
 * with their counts in that account. Picking one lists that account's
 * messages with the tag. Nothing for a mailbox a person shared or a server
 * without metadata, where the user's own tags above stand for every account
 * as before.
 */
export function SharedAccountTags({
  loginId,
  accountId,
  selectedKeyword,
  expandedTags,
  onTagSelect,
  onToggleExpand,
  colorful,
}: {
  loginId: string;
  accountId: string;
  /** The tag picked in this account's list, if any. */
  selectedKeyword: string | null;
  expandedTags: Set<string>;
  onTagSelect?: (keywordId: string | null, accountId?: string | null) => void;
  onToggleExpand: (keywordId: string) => void;
  colorful: boolean;
}) {
  const t = useTranslations('shared_tags');
  const router = useRouter();
  const scope = useMemo(() => ({ loginId, accountId }), [loginId, accountId]);
  const { definitions, shared } = useAccountTags(scope);
  const nestedTags = useSettingsStore((s) => s.nestedTags);
  const [expanded, setExpanded] = useState(true);
  const tree = useMemo(
    () => (nestedTags ? buildKeywordTree(definitions) : definitions.map((kw) => ({ ...kw, children: [], depth: 0 }))),
    [definitions, nestedTags],
  );
  const ids = useMemo(() => definitions.map((kw) => kw.id), [definitions]);
  const counts = useSharedTagCounts(accountId, ids, shared && expanded);
  const select = useCallback(
    (keywordId: string | null) => onTagSelect?.(keywordId, keywordId ? accountId : null),
    [onTagSelect, accountId],
  );
  if (!shared || definitions.length === 0) return null;
  return (
    <TagScopeContext.Provider value={scope}>
      <div data-testid="shared-account-tags">
        <SidebarSectionHeader
          label={t('sidebar_heading')}
          expanded={expanded}
          onToggle={() => setExpanded((open) => !open)}
          onSettings={() => router.push(buildSettingsPath('organize', 'shared-tags'))}
          settingsTitle={t('edit')}
          testId="section-shared-tags"
          isCollapsed={false}
          sub
        />
        {expanded && tree.map((node) => (
          <TagItem
            key={node.id}
            node={node}
            selectedKeyword={selectedKeyword}
            expandedTags={expandedTags}
            isCollapsed={false}
            onTagSelect={select}
            onToggleExpand={onToggleExpand}
            tagCounts={counts}
            colorful={colorful}
          />
        ))}
      </div>
    </TagScopeContext.Provider>
  );
}
