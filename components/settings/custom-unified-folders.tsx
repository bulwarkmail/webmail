"use client";

import { validCustomFolderName } from "@/lib/custom-unified";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { useSettingsStore } from "@/stores/settings-store";
import type { Mailbox } from "@/lib/jmap/types";
import { localizeMailboxName } from "@/lib/mailbox-label";

export function CustomUnifiedFolders({ accountId, mailboxes }: { accountId: string; mailboxes: Mailbox[] }) {
  const t = useTranslations("settings.appearance.custom_folders");
  const sidebar = useTranslations("sidebar");
  const all = useSettingsStore(s => s.customUnifiedFolders);
  const update = useSettingsStore(s => s.updateSetting);
  const folders = all?.[accountId] ?? [];
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [ids, setIds] = useState<string[]>([]);
  const trimmed = name.trim();
  const duplicate = folders.some(f => f.name === trimmed && f.name !== editing);
  const button = "rounded-md border px-3 py-1.5 hover:bg-muted disabled:opacity-50";
  function save(remove: boolean) {
    const next = folders.filter(f => f.name !== editing);
    if (!remove) next.push({ name: trimmed, mailboxIds: ids });
    update("customUnifiedFolders", { ...all, [accountId]: next });
    setEditing(null);
  }
  function path(m: Mailbox): string {
    const seen = new Set<string>();
    const parts: string[] = [];
    let item: Mailbox | undefined = m;
    while (item && !seen.has(item.id)) {
      seen.add(item.id);
      parts.unshift(localizeMailboxName(item.role, item.name, k => sidebar(`mailboxes.${k}`)));
      const parent: string | null | undefined = item.parentId;
      item = parent ? mailboxes.find(mb => mb.id === parent) : undefined;
    }
    return parts.join(" / ");
  }
  return (
    <section className="ms-4 space-y-2 border-s-2 border-border ps-3 py-2 text-sm">
      <h4 className="font-medium">{t("title")}</h4>
      <p className="text-xs text-muted-foreground">{t("hint")}</p>
      {editing === null ? (
        <div className="flex flex-wrap gap-2">
          {folders.map(f => (
            <button type="button" className={button} key={f.name} onClick={() => {
              setEditing(f.name);
              setName(f.name);
              setIds(f.mailboxIds);
            }}>{f.name} ({f.mailboxIds.length})</button>
          ))}
          <button type="button" className={button} onClick={() => {
            setEditing("");
            setName("");
            setIds([]);
          }}>{t("add")}</button>
        </div>
      ) : (
        <>
          <input className="w-full rounded-md border bg-background p-2" aria-label={t("name")}
            placeholder={t("name")} maxLength={80} value={name} onChange={e => setName(e.target.value)} />
          {duplicate && <p role="alert">{t("duplicate")}</p>}
          <div className="max-h-56 overflow-y-auto">
            {mailboxes.map(m => (
              <label key={m.id} className="flex items-center gap-2 rounded-md p-1.5 hover:bg-muted">
                <input type="checkbox" checked={ids.includes(m.id)} onChange={e =>
                  setIds(e.target.checked ? [...ids, m.id] : ids.filter(id => id !== m.id))} />
                {path(m)}
              </label>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} disabled={!validCustomFolderName(trimmed) || duplicate || !ids.length}
              onClick={() => save(false)}>{t("save")}</button>
            <button type="button" className={button} onClick={() => setEditing(null)}>{t("cancel")}</button>
            {editing && <button type="button" className={button} onClick={() => save(true)}>{t("remove")}</button>}
          </div>
        </>
      )}
    </section>
  );
}
