"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import type { Mailbox } from "@/lib/jmap/types";
import type { SavedSearch } from "@/lib/jmap/search-utils";
import { groupSearchScopeFolders, SEARCH_SCOPE_ALL_FOLDERS } from "@/lib/search-scope-folders";
import { localizeMailboxName } from "@/lib/mailbox-label";
import { Button } from "@/components/ui/button";

/**
 * Save and Update, in the filter panel's button row beside Search and in its
 * size. `helpId` names the line that says why saving is off, when it is.
 */
export function SavedSearchButtons({ canSave, helpId, selected, onSave }: {
  canSave: boolean;
  helpId?: string;
  selected?: SavedSearch;
  onSave: (existing?: SavedSearch) => void;
}) {
  const tSaved = useTranslations("saved_searches");
  return (
    <>
      <Button type="button" size="sm" variant="outline" className="h-8 px-3 text-xs" disabled={!canSave}
        aria-describedby={helpId} onClick={() => onSave()}>
        {tSaved("save")}
      </Button>
      {selected && (
        <Button type="button" size="sm" variant="outline" className="h-8 px-3 text-xs" disabled={!canSave}
          aria-describedby={helpId}
          onClick={() => onSave(selected)}>
          {tSaved("update")}
        </Button>
      )}
    </>
  );
}

/**
 * The folder the advanced search runs in. It scopes the search only and does
 * not navigate the mail list. Own folders come flat, shared and group folders
 * under their owner account, so a group's "Inbox" is not mistaken for the
 * user's own (#1082).
 */
export function SearchFolderSelect({ className, mailboxes, value, onChange }: {
  className: string;
  mailboxes: Mailbox[];
  value: string;
  onChange: (mailboxId: string) => void;
}) {
  const t = useTranslations();
  const folders = useMemo(() => groupSearchScopeFolders(mailboxes), [mailboxes]);
  return (
    <select
      aria-label={t('advanced_search.search_in')}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={className}
    >
      <option value="">{t("advanced_search.all_folders_except_spam_trash")}</option>
      <option value={SEARCH_SCOPE_ALL_FOLDERS}>{t("advanced_search.all_folders")}</option>
      {folders.own.map((mb) => (
        <option key={mb.id} value={mb.id}>
          {"\u00A0".repeat(mb.depth * 3)}{localizeMailboxName(mb.role, mb.name, (k) => t(`sidebar.mailboxes.${k}`))}
        </option>
      ))}
      {folders.shared.map((group) => (
        <optgroup key={group.ownerId} label={group.label}>
          {group.mailboxes.map((mb) => (
            <option key={mb.id} value={mb.id}>
              {"\u00A0".repeat(mb.depth * 3)}{localizeMailboxName(mb.role, mb.name, (k) => t(`sidebar.mailboxes.${k}`))}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}
