"use client";

import { useTranslations } from "next-intl";
import { CheckSquare, ChevronDown, ChevronRight, Forward, Loader2, Mail, MailOpen, MessagesSquare, MoreVertical, Paperclip, Pin, Reply, ShieldAlert, ShieldCheck, Square, Star, Trash2, type AppIcon } from "@/components/icons";
import { PluginRowBadges } from "@/components/email/plugin-row-badges";
import { TagBadge } from "@/components/email/tag-badge";
import { TeamRowBadges } from "@/components/team-mailboxes/team-row-badges";
import { formatDate } from "@/lib/date-format";
import { formatFileSize } from "@/lib/file-size";
import { flagStarClass } from "@/lib/flag-colors";
import { emailInMailbox } from "@/lib/move-targets";
import { shownMailboxName } from "@/lib/mailbox-label";
import { participantName } from "@/lib/thread-utils";
import { cn } from "@/lib/cn";
import { useEmailStore } from "@/stores/email-store";
import { isIconColumn, type TableColumn, type TableColumnId } from "@/lib/table-columns";
import type { RowFacts } from "./row-facts";

/** A mark that is a button for the mouse; the keyboard has the row's keys and its menu (SR-01). */
function MarkButton({ icon: Icon, label, on, onClick, className, part }: {
  icon: AppIcon; label: string; on?: boolean; onClick?: () => void; className?: string; part: string;
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      data-mark={part}
      data-on={on ? "" : undefined}
      aria-label={label}
      aria-pressed={on}
      title={label}
      disabled={!onClick}
      onClick={(e) => { e.stopPropagation(); onClick?.(); }}
      onDoubleClick={(e) => e.stopPropagation()}
      className={cn(
        "flex h-full w-full items-center justify-center text-muted-foreground/40 enabled:hover:text-foreground",
        on && "text-muted-foreground",
        className,
      )}
    >
      <Icon className="h-3.5 w-3.5" />
    </button>
  );
}

function Marks({ facts, icons }: { facts: RowFacts; icons: { attachment?: boolean; junk?: boolean } }) {
  const t = useTranslations("email_list");
  const list: [string, AppIcon, string, boolean | undefined, string?][] = [
    ["pinned", Pin, t("pinned"), facts.pinned, "text-primary"],
    ["replied", Reply, t("replied"), facts.answered],
    ["forwarded", Forward, t("forwarded"), facts.forwarded],
    ["attachment", Paperclip, t("has_attachment"), icons.attachment && facts.attachment],
    ["junk", ShieldAlert, "", icons.junk && facts.inJunk],
  ];
  return list.map(([part, Icon, label, on, className]) => on && (
    <span key={part} data-mark={part} className="shrink-0" title={label || undefined}>
      <Icon className={cn("h-3.5 w-3.5 text-muted-foreground", className)} aria-hidden="true" />
    </span>
  ));
}

function ThreadToggle({ thread }: { thread: NonNullable<RowFacts["thread"]> }) {
  const Icon = thread.loading ? Loader2 : thread.expanded ? ChevronDown : ChevronRight;
  return (
    <button
      type="button"
      tabIndex={-1}
      data-expand-toggle=""
      aria-expanded={thread.expanded}
      aria-label={thread.label}
      onClick={(e) => { e.stopPropagation(); thread.onToggle(); }}
      className="-my-1 shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted/50 hover:text-foreground"
    >
      <Icon className={cn("h-3.5 w-3.5", thread.loading && "animate-spin", !thread.loading && !thread.expanded && "rtl:rotate-180")} />
    </button>
  );
}

function Tags({ facts, dots }: { facts: RowFacts; dots?: boolean }) {
  return facts.tagIds.map((id) => <TagBadge key={id} tagId={id} variant={dots ? "dot" : "badge"} scope={facts.tagScope} className="max-w-28 shrink-0" />);
}

function FolderName({ facts }: { facts: RowFacts }) {
  const t = useTranslations();
  const mailboxes = useEmailStore((s) => s.mailboxes);
  if (facts.email.sourceFolder) return shownMailboxName({ role: facts.email.sourceFolderRole, name: facts.email.sourceFolder }, t);
  return mailboxes.filter((mailbox) => emailInMailbox(facts.email, mailbox)).map((mailbox) => shownMailboxName(mailbox, t)).join(", ");
}

function Status({ facts }: { facts: RowFacts }) {
  const t = useTranslations("mail_list.status");
  if (facts.answered) return t("replied");
  if (facts.forwarded) return t("forwarded");
  return facts.unread ? t("unread") : t("read");
}

function TableCell({ id, facts, tagsHere }: { id: TableColumnId; facts: RowFacts; tagsHere: boolean }) {
  const t = useTranslations("mail_list");
  const tList = useTranslations("email_list");
  const { email } = facts;
  switch (id) {
    case "select": return (
      <button type="button" role="checkbox" tabIndex={-1} data-mark="select" aria-checked={facts.checked} aria-label={facts.selectLabel} onClick={facts.onCheck} className="flex h-full w-full items-center justify-center text-muted-foreground hover:text-foreground">
        {facts.checked ? <CheckSquare className="h-3.5 w-3.5 text-primary" /> : <Square className="h-3.5 w-3.5" />}
      </button>
    );
    case "thread": return facts.total > 1 && facts.level === 1
      ? <MarkButton part="thread" icon={MessagesSquare} on label={facts.thread?.label ?? t("messages", { count: facts.total })} onClick={facts.thread?.onToggle} />
      : null;
    case "star": return <MarkButton part="star" icon={Star} on={facts.starred} label={tList("starred")} onClick={facts.onToggleStar} className={facts.starred ? flagStarClass(facts.flagColor) : undefined} />;
    case "attachment": return facts.attachment ? <span data-mark="attachment" title={tList("has_attachment")} className="flex w-full justify-center"><Paperclip className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" /></span> : null;
    case "unread": return <MarkButton part="unread" icon={facts.unread ? Mail : MailOpen} on={facts.unread} label={facts.unread ? t("mark_read") : t("mark_unread")} onClick={facts.onMarkAsRead && (() => facts.onMarkAsRead!(facts.unread))} className={facts.unread ? "text-unread" : undefined} />;
    case "junk": return <MarkButton part="junk" icon={facts.inJunk ? ShieldCheck : ShieldAlert} on={facts.inJunk} label={facts.inJunk ? t("not_junk") : t("junk")} onClick={facts.onToggleJunk} />;
    case "delete": return <MarkButton part="delete" icon={Trash2} label={t("delete")} onClick={facts.onDelete} />;
    case "subject": return (
      <span className="flex min-w-0 items-center gap-1.5">
        {facts.level === 2 && <span aria-hidden="true" data-thread-indent="" className="w-5 shrink-0" />}
        {facts.thread && <ThreadToggle thread={facts.thread} />}
        {facts.draft && <span className="shrink-0 text-destructive">{tList("draft")}</span>}
        <span dir="auto" className="min-w-0 truncate"><bdi>{facts.subject}</bdi></span>
        {/* Without a column of their own. */}
        {tagsHere && <Tags facts={facts} dots />}
        <PluginRowBadges email={email} />
        <TeamRowBadges email={email} />
        <Marks facts={facts} icons={{}} />
      </span>
    );
    case "correspondent": return <span dir="auto" className="truncate">{facts.names}</span>;
    case "sender": return <span dir="auto" className="truncate">{(email.from ?? []).map(participantName).join(", ")}</span>;
    case "recipient": return <span dir="auto" className="truncate">{(email.to ?? []).map(participantName).join(", ")}</span>;
    case "date": return <span className="truncate tabular-nums">{facts.date}</span>;
    case "received": return <span className="truncate tabular-nums">{formatDate(email.receivedAt)}</span>;
    case "status": return <span className="truncate"><Status facts={facts} /></span>;
    case "size": return <span className="w-full truncate text-end tabular-nums">{formatFileSize(facts.size)}</span>;
    case "tags": return <span className="flex min-w-0 gap-1 overflow-hidden"><Tags facts={facts} /></span>;
    case "account": return <span className="truncate">{facts.account?.label ?? email.accountLabel}</span>;
    case "priority": return <span className="truncate">{facts.priority === "normal" ? null : tList(facts.priority === "high" ? "high_importance" : "low_importance")}</span>;
    case "unreadCount": return <span className="w-full text-end tabular-nums">{facts.total > 1 && facts.unreadCount > 0 ? facts.unreadCount : null}</span>;
    case "total": return <span className="w-full text-end tabular-nums">{facts.total > 1 ? facts.total : null}</span>;
    case "folder": return <span className="truncate"><FolderName facts={facts} /></span>;
  }
}

/** A row of the table: one cell per column, on the grid its header has. */
export function TableCells({ facts, columns }: { facts: RowFacts; columns: readonly TableColumn[] }) {
  const tagsHere = !columns.some(({ id }) => id === "tags");
  return (
    <div
      data-table-row=""
      className={cn("grid min-h-[var(--list-table-row)] items-center px-1 text-sm", facts.unread ? "font-semibold text-foreground" : "text-foreground/90")}
      style={{ gridTemplateColumns: "var(--list-columns)" }}
    >
      {columns.map(({ id }) => (
        <div key={id} role="gridcell" data-cell={id} className={cn("flex h-full min-w-0 items-center", !isIconColumn(id) && "px-1.5")}>
          <TableCell id={id} facts={facts} tagsHere={tagsHere} />
        </div>
      ))}
    </div>
  );
}

/**
 * A row as a card: who and when, the subject, and, with three lines, the replies, tags
 * and marks below it; with two they end the subject's line. Messages of an unfolded
 * conversation hang on a line below their first one.
 */
export function CardLines({ facts, lines }: { facts: RowFacts; lines: 2 | 3 }) {
  const t = useTranslations("mail_list");
  const tList = useTranslations("email_list");
  const info = (
    <>
      <Tags facts={facts} />
      <PluginRowBadges email={facts.email} />
      <TeamRowBadges email={facts.email} />
      <Marks facts={facts} icons={{ attachment: true, junk: true }} />
      <span data-card-star="" className="flex h-4 w-4 shrink-0"><MarkButton part="star" icon={Star} on={facts.starred} label={tList("starred")} onClick={facts.onToggleStar} className={facts.starred ? flagStarClass(facts.flagColor) : undefined} /></span>
    </>
  );
  const replies = facts.total > 1 && facts.level === 1 && (
    <button
      type="button"
      tabIndex={-1}
      data-card-replies=""
      data-expand-toggle={facts.thread ? "" : undefined}
      aria-expanded={facts.thread?.expanded}
      disabled={!facts.thread}
      onClick={(e) => { e.stopPropagation(); facts.thread?.onToggle(); }}
      className="-ms-1 inline-flex shrink-0 items-center gap-1 rounded px-1 text-xs text-muted-foreground enabled:hover:bg-muted enabled:hover:text-foreground"
    >
      {facts.thread && (facts.thread.loading
        ? <Loader2 className="h-3 w-3 animate-spin" />
        : facts.thread.expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3 rtl:rotate-180" />)}
      {t("replies", { count: facts.total - 1 })}
    </button>
  );
  return (
    <div
      role="gridcell"
      data-card={lines}
      data-card-level={facts.level}
      data-card-last={facts.last ? "" : undefined}
      className={cn("relative flex min-h-[var(--list-card-row)] flex-col justify-center gap-0.5 py-1.5 ps-5 pe-3 text-sm", facts.level === 2 && "ps-10")}
    >
      {facts.level === 2 && <span aria-hidden="true" data-thread-line="" className={cn("absolute start-6 top-0 border-s border-dashed border-border", facts.last ? "h-1/2" : "h-full")} />}
      {facts.unread && <span aria-hidden="true" data-card-unread="" className="absolute start-1.5 top-3 h-2 w-2 rounded-full bg-unread" />}
      <div data-card-line="sender" className="flex min-w-0 items-baseline gap-2">
        {facts.account?.color && <span aria-hidden="true" data-card-account="" className="h-2 w-2 shrink-0 self-center rounded-full" style={{ backgroundColor: facts.account.color }} title={facts.account.label} />}
        <span dir="auto" data-card-name="" className={cn("min-w-0 flex-1 truncate", facts.unread ? "font-semibold text-foreground" : "text-foreground/90")}>{facts.names}</span>
        <span data-card-date="" className="shrink-0 text-xs tabular-nums text-muted-foreground">{facts.date}</span>
        {facts.onMenu && (
          <button type="button" tabIndex={-1} data-card-menu="" aria-label={tList("row_actions")} title={tList("row_actions")} onClick={(e) => { e.stopPropagation(); facts.onMenu!(e); }} className="-me-1 shrink-0 self-center rounded text-muted-foreground hover:bg-muted hover:text-foreground">
            <MoreVertical className="h-4 w-4" />
          </button>
        )}
      </div>
      <div data-card-line="subject" className="flex min-w-0 items-center gap-1.5">
        {facts.draft && <span className="shrink-0 text-destructive">{tList("draft")}</span>}
        <span dir="auto" data-card-subject="" className={cn("min-w-0 flex-1 truncate", facts.unread ? "font-semibold text-foreground" : "text-muted-foreground")}><bdi>{facts.subject}</bdi></span>
        {lines === 2 && <>{replies}{info}</>}
      </div>
      {lines === 3 && (
        <div data-card-line="info" className="flex min-h-4 min-w-0 items-center justify-end gap-1.5 overflow-hidden">
          {replies}
          <span className="flex-1" />
          {info}
        </div>
      )}
    </div>
  );
}
