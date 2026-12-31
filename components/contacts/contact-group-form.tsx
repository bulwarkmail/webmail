"use client";

import { PANE_HEAD_CLASS, PANE_HEAD_TITLE_CLASS } from "@/components/ui/pane-head";
import { useState, useMemo, useEffect } from "react";
import { useTranslations } from "next-intl";
import { Check, X } from "@/components/icons";
import { SearchField } from "@/components/ui/search-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Avatar } from "@/components/ui/avatar";
import { cn } from "@/lib/cn";
import { foldCase } from "@/lib/lower-case-same-length";
import { useCornerInUse } from "@/hooks/use-corner-in-use";
import { useBottomControls } from "@/hooks/use-bottom-controls";
import type { ContactCard } from "@/lib/jmap/types";
import { getContactDisplayName, getContactPrimaryEmail } from "@/stores/contact-store";

/** A form with unsaved changes, to open it again as it was. */
export interface ContactGroupFormDraft {
  name: string;
  memberIds: string[];
  /** The name and members it opened with. */
  start: { name: string; members: string };
}

interface ContactGroupFormProps {
  group?: ContactCard | null;
  individuals: ContactCard[];
  currentMemberIds?: string[];
  onSave: (name: string, memberIds: string[]) => Promise<void>;
  onCancel: () => void;
  /** Opens the form with what a draft held instead of the group. */
  restore?: ContactGroupFormDraft;
  /** Reports what the form holds while it has changes not yet saved, else null. */
  onDraftChange?: (draft: ContactGroupFormDraft | null) => void;
}

export function ContactGroupForm({
  group,
  individuals,
  currentMemberIds = [],
  onSave,
  onCancel,
  restore,
  onDraftChange,
}: ContactGroupFormProps) {
  useCornerInUse();
  const t = useTranslations("contacts");
  const isEditing = !!group;

  const [name, setName] = useState(
    restore?.name ?? (group ? getContactDisplayName(group) : "")
  );
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    new Set(restore?.memberIds ?? currentMemberIds)
  );
  const [memberSearch, setMemberSearch] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const members = [...selectedIds].sort().join(",");
  const [start] = useState(() => restore?.start ?? { name, members });
  const dirty = name !== start.name || members !== start.members;
  const draft = useMemo<ContactGroupFormDraft | null>(
    () => (dirty ? { name, memberIds: [...selectedIds], start } : null),
    [dirty, name, selectedIds, start],
  );
  useEffect(() => { onDraftChange?.(draft); }, [draft, onDraftChange]);
  const footerRef = useBottomControls();

  const filteredIndividuals = useMemo(() => {
    if (!memberSearch) return individuals;
    const lower = foldCase(memberSearch);
    return individuals.filter((c) => {
      const n = foldCase(getContactDisplayName(c));
      const e = foldCase(getContactPrimaryEmail(c));
      return n.includes(lower) || e.includes(lower);
    });
  }, [individuals, memberSearch]);

  const toggleMember = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    setSelectedIds(next);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!name.trim()) {
      setError(t("groups.name_required"));
      return;
    }

    setIsSaving(true);
    try {
      await onSave(name.trim(), Array.from(selectedIds));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("groups.save_failed"));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="flex flex-col h-full">
      <div data-window-top-row="" className={PANE_HEAD_CLASS}>
        <h2 className={PANE_HEAD_TITLE_CLASS}>
          {isEditing ? t("groups.edit") : t("groups.create")}
        </h2>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
        {error && (
          <div role="alert" className="text-sm text-destructive bg-destructive/10 px-3 py-2 rounded-md">
            {error}
          </div>
        )}

        <div>
          <label className="text-sm text-muted-foreground mb-1 block">
            {t("groups.name_label")}
          </label>
          <Input
            aria-label={t("groups.name_label")}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("groups.name_placeholder")}
            autoFocus
          />
        </div>

        <div>
          <label className="text-sm text-muted-foreground mb-2 block">
            {t("groups.members_label")} ({selectedIds.size})
          </label>
          <SearchField
            label={t("groups.search_members")}
            wrapperClassName="relative mb-2"
            value={memberSearch}
            onChange={(e) => setMemberSearch(e.target.value)}
          />

          <div className="border rounded-md max-h-64 overflow-y-auto divide-y divide-border">
            {filteredIndividuals.length === 0 ? (
              <div className="px-4 py-6 text-sm text-muted-foreground text-center">
                {t("empty_search")}
              </div>
            ) : (
              filteredIndividuals.map((contact) => {
                const cName = getContactDisplayName(contact);
                const cEmail = getContactPrimaryEmail(contact);
                const isSelected = selectedIds.has(contact.id);
                return (
                  <button
                    key={contact.id}
                    type="button"
                    onClick={() => toggleMember(contact.id)}
                    className={cn(
                      "w-full flex items-center gap-3 px-3 py-2.5 text-start transition-colors",
                      "hover:bg-muted",
                      isSelected && "bg-primary/5"
                    )}
                  >
                    <div className={cn(
                      "w-5 h-5 rounded border flex items-center justify-center flex-shrink-0 transition-colors",
                      isSelected
                        ? "bg-primary border-primary text-primary-foreground"
                        : "border-border"
                    )}>
                      {isSelected && <Check className="w-3 h-3" />}
                    </div>
                    <Avatar name={cName} email={cEmail} size="sm" />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium truncate">{cName}</div>
                      {cEmail && (
                        <div className="text-xs text-muted-foreground truncate">{cEmail}</div>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {selectedIds.size > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {Array.from(selectedIds).map((id) => {
              const contact = individuals.find((c) => c.id === id);
              if (!contact) return null;
              return (
                <span
                  key={id}
                  className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded-full bg-primary/10 text-primary"
                >
                  {getContactDisplayName(contact)}
                  <button
                    type="button"
                    onClick={() => toggleMember(id)}
                    aria-label={t("groups.remove_member", { name: getContactDisplayName(contact) })}
                    title={t("groups.remove_member", { name: getContactDisplayName(contact) })}
                    className="hover:text-destructive"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              );
            })}
          </div>
        )}
      </div>

      {/* Toasts sit above Save and Cancel, not on them. */}
      <div ref={footerRef} className="flex items-center justify-end gap-2 px-6 py-4 border-t border-border">
        <Button type="button" variant="outline" onClick={onCancel} disabled={isSaving}>
          {t("form.cancel")}
        </Button>
        <Button type="submit" disabled={isSaving}>
          {isSaving ? (isEditing ? t("form.updating") : t("form.creating")) : t("form.save")}
        </Button>
      </div>
    </form>
  );
}
