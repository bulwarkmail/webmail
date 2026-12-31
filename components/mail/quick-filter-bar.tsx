"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Filter, Mail, Paperclip, Pin, Star, Tag, User, type AppIcon } from "@/components/icons";
import { TagBadge } from "@/components/email/tag-badge";
import { ContextMenu, ContextMenuCheckItem } from "@/components/ui/context-menu";
import { ToolbarButton, ToolbarSearch } from "@/components/ui/toolbar";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useAccountTags } from "@/hooks/use-account-tags";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";
import { cn } from "@/lib/cn";
import { isComposingKey } from "@/lib/composing-key";
import { QUICK_FILTER_FIELDS, isQuickFilterOn, type QuickFilter } from "@/lib/jmap/search-utils";
import { pickedTagsOf } from "@/lib/known-tag-ids";
import { useAuthStore } from "@/stores/auth-store";
import { useContactStore } from "@/stores/contact-store";
import { useEmailStore } from "@/stores/email-store";

/** Addresses the "Contact" filter asks the server for, one condition each. */
const MAX_CONTACT_ADDRESSES = 1000;
const TYPING_PAUSE_MS = 300;

/**
 * The addresses of one login's contacts. They go to its server as conditions, so another
 * login's address book has no place in them.
 */
function contactAddresses(login: string | null): string[] {
  const { activeAccountId } = useAuthStore.getState();
  const all = useContactStore.getState().contacts.filter((contact) => (contact.localAccountId ?? activeAccountId) === login).flatMap((contact) => Object.values(contact.emails ?? {}).map(({ address }) => address?.toLowerCase()));
  return [...new Set(all.filter((address): address is string => !!address))].slice(0, MAX_CONTACT_ADDRESSES);
}

function Toggle({ icon: Icon, label, on, onClick, part }: { icon?: AppIcon; label: string; on: boolean; onClick: () => void; part: string }) {
  return (
    <button
      type="button"
      data-quick-filter={part}
      aria-pressed={on}
      title={label}
      onClick={onClick}
      className={cn(
        "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground",
        on && "bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary",
        Icon && "hidden @min-[31rem]/quick-filter:inline-flex",
      )}
    >
      {Icon && <Icon className="h-3.5 w-3.5 shrink-0" />}
      {label}
    </button>
  );
}

/**
 * Narrows the open folder: by state, contact, tags, attachment and text, with where to
 * look for it. It ends with the folder it was set in, unless it is pinned.
 */
export function QuickFilterBar({ onClose }: { onClose: () => void }) {
  const t = useTranslations("mail_list.quick_filter");
  const emailStore = useEmailStoreApi();
  const client = useAuthStore((s) => s.client);
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const quick = useEmailStore((s) => s.searchFilters.quick) ?? null;
  const shown = useEmailStore((s) => (isQuickFilterOn(s.searchFilters.quick) && !s.isLoading ? { count: s.totalEmails || s.emails.length } : null)?.count);
  const [text, setText] = useState(quick?.text ?? "");
  const typing = useRef<ReturnType<typeof setTimeout> | null>(null);
  const root = useRef<HTMLDivElement>(null);
  // Cleared elsewhere, or by opening another folder.
  const kept = quick?.text ?? "";
  // A list over several accounts asks several servers, each of which would get everybody's contacts.
  const oneLogin = useEmailStore((s) => !s.isUnifiedView && !s.crossView);
  const login = useEmailStore((s) => s.viewingAccountId) ?? activeAccountId;
  const scope = login && login !== activeAccountId ? { loginId: login, accountId: null } : null;
  const { definitions: tags } = useAccountTags(scope);
  const ofContacts = !!quick?.contacts && quick.contactsLogin === login;
  useEffect(() => { setText(kept); }, [kept]);
  useEffect(() => () => { if (typing.current) clearTimeout(typing.current); }, []);

  const apply = (patch: Partial<QuickFilter>) => {
    // What was typed a moment ago goes along with a button that is pressed right after.
    const typed = typing.current ? { text } : null;
    if (typing.current) clearTimeout(typing.current);
    typing.current = null;
    const { searchFilters, setSearchFilters, scopeSearchToOpenFolder, isUnifiedView, advancedSearch } = emailStore.getState();
    setSearchFilters({ quick: { ...searchFilters.quick, ...typed, ...patch } });
    if (!isUnifiedView) scopeSearchToOpenFolder();
    if (client) void advancedSearch(client);
  };
  const toggle = (key: "unread" | "starred" | "attachment") => apply({ [key]: quick?.[key] ? undefined : true });
  const picked = quick?.tags;
  // As the server is asked (stores/email/asked-filters.ts).
  const pickedIds = (oneLogin ? pickedTagsOf(picked?.ids, login) : picked?.ids) ?? [];
  const pickTag = (id: string) => {
    const ids = pickedIds.includes(id) ? pickedIds.filter((other) => other !== id) : [...pickedIds, id];
    apply({ tags: { ids: ids.length > 0 ? ids : undefined, match: picked?.match ?? "any" } });
  };
  const toggles = [
    { part: "unread", icon: Mail, on: !!quick?.unread, run: () => toggle("unread") },
    { part: "starred", icon: Star, on: !!quick?.starred, run: () => toggle("starred") },
    ...(oneLogin ? [{ part: "contact" as const, icon: User, on: ofContacts, run: () => apply(ofContacts || !login ? { contacts: undefined } : { contacts: contactAddresses(login), contactsLogin: login }) }] : []),
    { part: "tags", icon: Tag, on: !!picked, run: () => apply({ tags: picked ? undefined : { match: "any" } }) },
    { part: "attachment", icon: Paperclip, on: !!quick?.attachment, run: () => toggle("attachment") },
  ] as const;
  const menu = useContextMenu<null>();
  const where = quick?.where ?? [...QUICK_FILTER_FIELDS];

  return (
    <div ref={root} role="toolbar" aria-label={t("label")} data-quick-filter-bar="" className="@container/quick-filter shrink-0 space-y-1 border-b border-border bg-background px-2 py-1">
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <button
          type="button"
          data-quick-filter="pin"
          aria-pressed={!!quick?.pinned}
          aria-label={t("pin")}
          title={t("pin")}
          onClick={() => emailStore.getState().setSearchFilters({ quick: { ...quick, pinned: !quick?.pinned } })}
          className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted", quick?.pinned && "bg-primary/10 text-primary")}
        >
          <Pin className="h-3.5 w-3.5" />
        </button>
        <div className="min-w-32 flex-1">
          <ToolbarSearch
            data-quick-filter-text=""
            data-search-input=""
            value={text}
            placeholder={t("placeholder")}
            aria-label={t("placeholder")}
            onChange={(e) => {
              const value = e.target.value;
              setText(value);
              if (typing.current) clearTimeout(typing.current);
              typing.current = setTimeout(() => apply({ text: value }), TYPING_PAUSE_MS);
            }}
            onKeyDown={(e) => {
              if (isComposingKey(e)) return;
              if (e.key === "Enter") apply({ text });
              else if (e.key === "Escape") {
                // First the text goes, then the bar.
                e.stopPropagation();
                if (text) { setText(""); apply({ text: "" }); } else onClose();
              }
            }}
          />
        </div>
        {toggles.map(({ part, icon, on, run }) => (
          <Toggle key={part} part={part} icon={icon} label={t(part)} on={on} onClick={run} />
        ))}
        {/* In a list too narrow for them the buttons are in a menu. */}
        <ToolbarButton
          label={t("more")}
          data-quick-filter-more=""
          aria-haspopup="menu"
          aria-expanded={menu.contextMenu.isOpen}
          active={toggles.some(({ on }) => on)}
          className="@min-[31rem]/quick-filter:hidden"
          onClick={(e) => menu.openContextMenuFrom(e.currentTarget, null, "end")}
        >
          <Filter />
        </ToolbarButton>
        <ContextMenu ref={menu.menuRef} isOpen={menu.contextMenu.isOpen} position={menu.contextMenu.position} onClose={menu.closeContextMenu} label={t("more")}>
          {toggles.map(({ part, icon, on, run }) => <ContextMenuCheckItem key={part} icon={icon} label={t(part)} checked={on} onClick={run} />)}
        </ContextMenu>
        {shown !== undefined && <span role="status" data-quick-filter-count="" className="shrink-0 px-1 text-xs text-muted-foreground">{t("count", { count: shown })}</span>}
      </div>
      {text.trim() && (
        <div data-quick-filter-where="" className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
          <span className="px-1">{t("where")}</span>
          {QUICK_FILTER_FIELDS.map((field) => (
            <Toggle
              key={field}
              part={`where-${field}`}
              label={t(`field.${field}`)}
              on={where.includes(field)}
              onClick={() => {
                const next = where.includes(field) ? where.filter((other) => other !== field) : [...where, field];
                if (next.length > 0) apply({ where: next });
              }}
            />
          ))}
        </div>
      )}
      {picked && tags.length > 0 && (
        <div data-quick-filter-tags="" className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
          <select
            aria-label={t("tags_match")}
            value={picked.match}
            onChange={(e) => apply({ tags: { ...picked, match: e.target.value as "any" | "all" | "none" } })}
            className="h-7 rounded-md border border-input bg-background px-1 text-foreground"
          >
            {(["any", "all", "none"] as const).map((match) => <option key={match} value={match}>{t(`match.${match}`)}</option>)}
          </select>
          {tags.map((tag) => (
            <button key={tag.id} type="button" aria-pressed={pickedIds.includes(tag.id)} onClick={() => pickTag(tag.id)} className={cn("rounded-md opacity-60 hover:opacity-100", pickedIds.includes(tag.id) && "opacity-100 outline outline-1 outline-primary")}>
              <TagBadge tagId={tag.id} variant="badge" scope={scope} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
