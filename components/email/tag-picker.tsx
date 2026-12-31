"use client";

import { useContext, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Check, Minus, Plus, Search } from "@/components/icons";
import { cn } from "@/lib/cn";
import { isComposingKey } from "@/lib/composing-key";
import { addOwnTag, clientForLogin } from "@/stores/own-tags";
import { tagPolicy } from "@/stores/tag-policy";
import { useSettingsStore } from "@/stores/settings-store";
import { KEYWORD_PALETTE_ROWS } from "@/stores/settings-keywords";
import { SharedTagsSaveDeferredError, saveSharedTags, sharedTagsKey } from "@/stores/shared-tags-store";
import { toast } from "@/stores/toast-store";
import { MetadataTooLargeError } from "@/lib/jmap/bulwark-metadata";
import { buildKeywordTree, chooseKeywordId, isKeywordNameTaken, MAX_KEYWORD_ID_LENGTH, type KeywordNode } from "@/lib/keyword-nesting";
import { useKeywordFormat } from "@/hooks/use-keyword-format";
import { useRestriction } from "@/hooks/use-restriction";
import { usePolicyStore } from "@/stores/policy-store";
import {
  TagScopeContext,
  maySetSharedTags,
  useAccountTags,
  useInboxRights,
  type TagScope,
} from "@/hooks/use-account-tags";

/** Below this many tags a filter box costs more room than it saves. */
const SEARCH_THRESHOLD = 10;

const NO_IDS: string[] = [];

/**
 * The list of tags to apply to a message.
 *
 * Shared by all four places one appears - the toolbar popover, the overflow
 * flyout, the mobile sheet and the context menu - because they had drifted into
 * four different dot sizes, check alignments and separators, and only one of
 * them capped its height.
 *
 * Nested tags are drawn as a tree rather than repeating the parent's name on
 * every child. Filtering flattens it: with a query the hierarchy is noise, and
 * the full path is what gets matched.
 */
export function TagPicker({
  selectedIds,
  partialIds = NO_IDS,
  onToggle,
  touch = false,
  scope,
}: {
  selectedIds: string[];
  /**
   * Tags only some of the messages carry, when the picker stands for a
   * selection of several. Drawn with a dash instead of a check.
   */
  partialIds?: string[];
  onToggle: (tagId: string) => void;
  /** Larger hit areas for the mobile sheet. */
  touch?: boolean;
  /**
   * The account whose tags to offer (a group account offers its shared
   * tags). Undefined: the TagScopeContext around the picker; null: the
   * active login's own tags.
   */
  scope?: TagScope | null;
}) {
  const t = useTranslations("email_viewer");
  const tShared = useTranslations("shared_tags");
  const contextScope = useContext(TagScopeContext);
  const effectiveScope = scope === undefined ? contextScope : scope;
  const { definitions: keywords, shared } = useAccountTags(scope);
  const nestedTags = useSettingsStore((state) => state.nestedTags);
  const { tagName, tagColor } = useKeywordFormat(scope);
  const [query, setQuery] = useState("");
  // "New tag" right here (MAIL-31): a name field in the picker; the tag gets
  // the next colour of the palette and goes straight onto the message. It
  // joins the list on offer: the own tags of the message's login, or in a group account the
  // group's shared tags. A personal tag would show there to nobody by its
  // name, so a member who may not change the shared tags gets no "New tag".
  // With own tags turned off (customKeywordsEnabled) the user's list is the
  // admin's, so there is none outside a group account either.
  const { locked: sharedLocked } = useRestriction("sharedTags");
  const ownTagsEnabled = usePolicyStore((policy) => tagPolicy(effectiveScope?.loginId, policy).allowed);
  const inboxRights = useInboxRights(effectiveScope, shared);
  const mayCreate = shared ? !sharedLocked && maySetSharedTags(inboxRights) : ownTagsEnabled;
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [newName, setNewName] = useState("");
  const newId = chooseKeywordId(null, newName, keywords.map((k) => k.id));
  const newError = !newName.trim() ? null
    : isKeywordNameTaken(keywords, null, newName) ? t("tag_exists")
    : newId.length > MAX_KEYWORD_ID_LENGTH ? t("tag_name_invalid")
    : null;
  const createTag = async () => {
    if (!newName.trim() || newError || saving || !mayCreate) return;
    const palette = KEYWORD_PALETTE_ROWS[1];
    const tag = { id: newId, label: newName.trim(), color: palette[keywords.length % palette.length] };
    if (shared) {
      if (!effectiveScope?.accountId) return;
      const client = clientForLogin(effectiveScope.loginId);
      if (!client) return;
      setSaving(true);
      try {
        await saveSharedTags(sharedTagsKey(effectiveScope.loginId, effectiveScope.accountId), effectiveScope.accountId, client, [
          { id: tag.id, value: { label: tag.label, color: tag.color } },
        ]);
      } catch (error) {
        if (error instanceof SharedTagsSaveDeferredError) {
          // Kept and shown; sent again when the server answers.
          toast.warning(tShared("save_failed"));
        } else {
          toast.error(error instanceof MetadataTooLargeError ? tShared("too_many") : tShared("save_failed"));
          return;
        }
      } finally {
        setSaving(false);
      }
    } else if (!addOwnTag(tag, effectiveScope?.loginId)) {
      return;
    }
    setCreating(false);
    setNewName("");
    onToggle(tag.id);
  };

  const trimmedQuery = query.trim().toLowerCase();

  /**
   * Tags on the message this client has no definition for - set from another
   * client, or outliving the tag they were made with. Listing them is the only
   * way to take one off, and they leave the list as they are deselected because
   * nothing but the message itself records that they exist.
   */
  const unknownIds = useMemo(
    () =>
      [...selectedIds, ...partialIds]
        .filter((id) => !keywords.some((keyword) => keyword.id === id))
        .sort((a, b) => tagName(a).localeCompare(tagName(b))),
    // `tagName` is rebuilt whenever the definitions or the nesting setting change.
    [selectedIds, partialIds, keywords, tagName],
  );

  const showSearch = keywords.length + unknownIds.length >= SEARCH_THRESHOLD;

  const matches = useMemo(
    () =>
      trimmedQuery
        ? [...keywords.map((keyword) => keyword.id), ...unknownIds].filter((id) =>
            tagName(id).toLowerCase().includes(trimmedQuery),
          )
        : [],
    [keywords, unknownIds, trimmedQuery, tagName],
  );

  const tree = useMemo(
    () => (nestedTags ? buildKeywordTree(keywords) : keywords.map((k) => ({ ...k, children: [], depth: 0 }))),
    [keywords, nestedTags],
  );

  const rowClass = cn(
    "w-full text-start flex items-center gap-2 hover:bg-muted cursor-pointer",
    touch ? "px-4 py-2.5 min-h-[44px] text-sm gap-3" : "px-3 py-1.5 text-sm pointer-coarse:min-h-11",
  );
  const dotClass = touch ? "w-3.5 h-3.5" : "w-3 h-3";
  const checkClass = touch ? "w-4 h-4" : "w-3.5 h-3.5";

  const renderRow = (id: string, label: string) => {
    const isActive = selectedIds.includes(id);
    const isPartial = !isActive && partialIds.includes(id);
    return (
      <button
        key={id}
        type="button"
        role="menuitemcheckbox"
        aria-checked={isActive ? true : isPartial ? "mixed" : false}
        onClick={() => onToggle(id)}
        className={cn(rowClass, isActive && "bg-accent font-medium")}
        title={tagName(id)}
      >
        <span className={cn("rounded-full flex-shrink-0", dotClass, tagColor(id).dot)} />
        <span className="flex-1 min-w-0 truncate">{label}</span>
        {isActive && <Check className={cn("ms-auto flex-shrink-0 text-foreground", checkClass)} />}
        {isPartial && <Minus className={cn("ms-auto flex-shrink-0 text-muted-foreground", checkClass)} />}
      </button>
    );
  };

  const renderBranch = (nodes: KeywordNode[]) =>
    nodes.map((node) => (
      <div key={node.id}>
        {renderRow(node.id, node.depth === 0 ? tagName(node.id) : node.label)}
        {node.children.length > 0 && <div className="ps-4">{renderBranch(node.children)}</div>}
      </div>
    ));

  return (
    <>
      {shared && (
        <p
          className={cn("text-xs text-muted-foreground", touch ? "px-4 pb-2" : "px-3 pb-1")}
          data-testid="tag-picker-shared"
        >
          {tShared("picker_heading")}
        </p>
      )}
      {showSearch && (
        <div className={cn("relative", touch ? "px-3 pb-2" : "px-2 pb-1")}>
          <Search className="absolute start-4 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
          <input
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("tag_filter_placeholder")}
            aria-label={t("tag_filter_placeholder")}
            className="w-full ps-8 pe-2 py-1 text-sm bg-muted border border-border rounded-md focus:outline-hidden"
          />
        </div>
      )}

      <div className="max-h-[min(20rem,60vh)] overflow-y-auto">
        {trimmedQuery ? (
          matches.length > 0 ? (
            matches.map((id) => renderRow(id, tagName(id)))
          ) : (
            <p className="px-3 py-2 text-sm text-muted-foreground">{t("tag_no_matches")}</p>
          )
        ) : (
          <>
            {renderBranch(tree)}
            {unknownIds.length > 0 && (
              <>
                {keywords.length > 0 && <div className="h-px bg-border my-1" />}
                {unknownIds.map((id) => renderRow(id, tagName(id)))}
              </>
            )}
          </>
        )}
      </div>
      {mayCreate && <div className="h-px bg-border my-1" />}
      {!mayCreate ? null : creating ? (
        <div className={cn(touch ? "px-3 pb-2" : "px-2 pb-1")}>
          <input
            type="text"
            autoFocus
            value={newName}
            onChange={(event) => setNewName(event.target.value)}
            onKeyDown={(event) => {
              if (isComposingKey(event)) return;
              if (event.key === "Enter") { event.preventDefault(); void createTag(); }
            }}
            placeholder={t("new_tag_placeholder")}
            aria-label={t("new_tag_placeholder")}
            aria-invalid={!!newError}
            aria-busy={saving || undefined}
            readOnly={saving}
            className={cn(
              "w-full px-2 py-1 text-sm bg-background border rounded-md focus:outline-hidden",
              newError ? "border-destructive" : "border-border",
            )}
          />
          {newError && <p role="alert" className="mt-1 text-xs text-destructive">{newError}</p>}
        </div>
      ) : (
        <button type="button" role="menuitem" onClick={() => setCreating(true)} className={cn(rowClass, "text-muted-foreground")} data-testid="tag-picker-new">
          <Plus className={checkClass} />
          <span className="flex-1">{t("new_tag")}</span>
        </button>
      )}
    </>
  );
}
