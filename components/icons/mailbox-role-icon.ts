import {
  AlarmSnooze,
  Archive,
  CalendarClock,
  FilePen,
  Inbox,
  LabelImportant,
  NotebookPen,
  Send,
  ShieldAlert,
  Star,
  Trash2,
  Users,
  type AppIcon,
} from "@/components/icons";

/** The icon of each JMAP mailbox role, as the folder list shows it. */
const ROLE_ICONS: Record<string, AppIcon> = {
  inbox: Inbox,
  sent: Send,
  drafts: FilePen,
  trash: Trash2,
  junk: ShieldAlert,
  archive: Archive,
  shared: Users,
  important: LabelImportant,
  memos: NotebookPen,
  scheduled: CalendarClock,
  snoozed: AlarmSnooze,
  flagged: Star,
};

/** The roles every mail account has a folder for, which Move lists mark. */
const STANDARD_ROLES = new Set(["inbox", "sent", "drafts", "trash", "junk", "archive"]);

/** The icon of a folder with this role, or null for a folder without one. */
export function mailboxRoleIcon(role?: string | null): AppIcon | null {
  return (role && Object.hasOwn(ROLE_ICONS, role) && ROLE_ICONS[role]) || null;
}

/** The icon of a folder with one of the standard roles (inbox to archive), else null. */
export function standardRoleIcon(role?: string | null): AppIcon | null {
  return role && STANDARD_ROLES.has(role) ? ROLE_ICONS[role] : null;
}
