import type { ReactNode } from "react";
import type { Email } from "@/lib/jmap/types";
import type { FlagColor } from "@/lib/flag-colors";
import type { MessagePriority } from "@/lib/message-priority";
import type { useEmailTagScope } from "@/hooks/use-account-tags";

/** What a row of the table or a card shows, whichever kind of row it is: a message, a conversation, or a message of an unfolded one. */
export interface RowFacts {
  /** Its message; of a conversation the newest. */
  email: Email;
  /** 2 for a message of an unfolded conversation, `last` for the last one. */
  level: 1 | 2;
  last?: boolean;
  /** Who it is from; in Sent and Drafts whom it is to. */
  names: string;
  subject: ReactNode;
  unread: boolean;
  starred: boolean;
  flagColor?: FlagColor;
  pinned?: boolean;
  answered: boolean;
  forwarded: boolean;
  attachment: boolean;
  priority: MessagePriority;
  date: ReactNode;
  size: number;
  /** Messages in it, and how many of them are unread. */
  total: number;
  unreadCount: number;
  tagIds: string[];
  tagScope: ReturnType<typeof useEmailTagScope>;
  account?: { label: string; color?: string };
  draft?: boolean;
  /** Of a conversation that unfolds in the list. */
  thread?: { expanded: boolean; loading: boolean; label: string; onToggle: () => void };
  checked: boolean;
  selectLabel: string;
  onCheck: (e: React.MouseEvent) => void;
  onToggleStar?: () => void;
  onMarkAsRead?: (read: boolean) => void;
  onDelete?: () => void;
  /** The row's menu, from a button of the card. */
  onMenu?: (e: React.MouseEvent) => void;
  /** Junk or not junk, by the folder the list shows. */
  onToggleJunk?: () => void;
  inJunk: boolean;
}
