"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Folder } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { validCustomFolderName, type CustomFolder } from "@/lib/custom-unified";
import type { Mailbox } from "@/lib/jmap/types";
import { localizeMailboxName } from "@/lib/mailbox-label";
import { useSettingsStore } from "@/stores/settings-store";
import { CheckboxRow, SettingItem } from "./settings-section";

/**
 * The views of the unified mailbox the user names themselves: which folders
 * of this login each one lists. The same name in another login joins them.
 */
export function CustomUnifiedFolders({ accountId, mailboxes }: { accountId: string; mailboxes: Mailbox[] }) {
  const t = useTranslations("settings.appearance.custom_folders");
  const tCommon = useTranslations("common");
  const tSidebar = useTranslations("sidebar");
  const all = useSettingsStore((s) => s.customUnifiedFolders);
  const updateSetting = useSettingsStore((s) => s.updateSetting);
  const folders = all?.[accountId] ?? [];
  // The view being edited; its name is empty for a new one.
  const [editing, setEditing] = useState<CustomFolder | null>(null);
  const [name, setName] = useState("");
  const [ids, setIds] = useState<string[]>([]);
  const trimmed = name.trim();
  const duplicate = folders.some((f) => f.name === trimmed && f.name !== editing?.name);

  const open = (folder: CustomFolder) => {
    setEditing(folder);
    setName(folder.name);
    setIds(folder.mailboxIds);
  };
  const save = (remove: boolean) => {
    const next = folders.filter((f) => f.name !== editing?.name);
    if (!remove) next.push({ name: trimmed, mailboxIds: ids });
    updateSetting("customUnifiedFolders", { ...all, [accountId]: next });
    setEditing(null);
  };

  const path = (mailbox: Mailbox): string => {
    const seen = new Set<string>();
    const parts: string[] = [];
    let item: Mailbox | undefined = mailbox;
    while (item && !seen.has(item.id)) {
      seen.add(item.id);
      parts.unshift(localizeMailboxName(item.role, item.name, (k) => tSidebar(`mailboxes.${k}`)));
      const parent: string | null | undefined = item.parentId;
      item = parent ? mailboxes.find((mb) => mb.id === parent) : undefined;
    }
    return parts.join(" / ");
  };

  return (
    <>
      <SettingItem nested label={t("title")} description={t("hint")}>
        {!editing && (
          <Button type="button" variant="outline" size="sm" onClick={() => open({ name: "", mailboxIds: [] })}>
            {t("add")}
          </Button>
        )}
      </SettingItem>
      {!editing && folders.map((folder) => (
        <SettingItem
          key={folder.name}
          nested
          label={folder.name}
          description={mailboxes.filter((m) => folder.mailboxIds.includes(m.id)).map(path).join(", ")}
        >
          <Button type="button" variant="outline" size="sm" aria-label={`${tCommon("edit")} ${folder.name}`} onClick={() => open(folder)}>
            {tCommon("edit")}
          </Button>
        </SettingItem>
      ))}
      {editing && (
        <div className="ms-4 border-s-2 border-border ps-3 space-y-3 py-2">
          <Field label={t("name")} error={duplicate ? t("duplicate") : undefined}>
            <Input maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <div className="space-y-0.5 max-h-56 overflow-y-auto" data-testid="custom-folder-list">
            {mailboxes.map((m) => (
              <CheckboxRow
                key={m.id}
                checked={ids.includes(m.id)}
                onChange={(checked) => setIds(checked ? [...ids, m.id] : ids.filter((id) => id !== m.id))}
                icon={<Folder className={cn("w-4 h-4 flex-shrink-0", m.role ? "text-primary" : "text-muted-foreground")} />}
              >
                {path(m)}
              </CheckboxRow>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={!validCustomFolderName(trimmed) || duplicate || !ids.length} onClick={() => save(false)}>
              {t("save")}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setEditing(null)}>{t("cancel")}</Button>
            {editing.name && (
              <Button type="button" variant="ghost" size="sm" className="text-destructive" onClick={() => save(true)}>{t("remove")}</Button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
