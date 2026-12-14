import type { ComponentType } from "react";
import { ChevronLeft, ChevronRight, Forward, Pencil, Reply, ReplyAll, StickyNote } from "@/components/icons";
import type { MessageActionKey } from "./message-actions";

type Icon = ComponentType<{ className?: string }>;

/** One of the reader's answering and paging actions, as the toolbar and the phone's bottom bar draw it. */
export interface ReaderBarAction {
  key: MessageActionKey | 'previous' | 'next';
  icon: Icon;
  /** The name shown with the icon. */
  label: string;
  /** The tooltip, or the name for a button that shows only its icon. */
  title: string;
  /** Unset: there is nothing to go to, and the button is off. */
  run?: () => void;
}

/**
 * The actions the reader's toolbar and the phone's bottom bar both offer:
 * Reply, Reply all, Forward and a team mailbox's Note; Edit for a draft; and
 * the previous and next message. Each surface decides which of them it shows
 * where, and draws them in its own markup.
 */
export interface ReaderBarActions {
  replies: ReaderBarAction[];
  editDraft: ReaderBarAction | null;
  previous: ReaderBarAction;
  next: ReaderBarAction;
}

type Translate = (key: string) => string;

export function readerBarActions({
  t,
  tTeam,
  withShortcut,
  onReply,
  onReplyAll,
  onForward,
  onEditDraft,
  onNavigatePrev,
  onNavigateNext,
  teamNote,
}: {
  /** The email_viewer messages. */
  t: Translate;
  /** The team_mailboxes messages. */
  tTeam: Translate;
  /** A label with the action's key, as the menus and the shortcut help name it. */
  withShortcut: (label: string, action: MessageActionKey) => string;
  onReply?: () => void;
  onReplyAll?: () => void;
  onForward?: () => void;
  onEditDraft?: () => void;
  onNavigatePrev?: () => void;
  onNavigateNext?: () => void;
  /** Opens the note field of a team mailbox; unset where the user may not write one. */
  teamNote?: () => void;
}): ReaderBarActions {
  const replies: ReaderBarAction[] = [
    // With no arguments: the mail page's handlers read an optional draft text first.
    { key: 'reply', icon: Reply, label: t('reply'), title: withShortcut(t('reply'), 'reply'), run: () => onReply?.() },
    { key: 'reply_all', icon: ReplyAll, label: t('reply_all'), title: withShortcut(t('reply_all'), 'reply_all'), run: () => onReplyAll?.() },
    { key: 'forward', icon: Forward, label: t('forward'), title: withShortcut(t('forward'), 'forward'), run: () => onForward?.() },
  ];
  if (teamNote) replies.push({ key: 'extra:team_note', icon: StickyNote, label: tTeam('note'), title: tTeam('note'), run: teamNote });
  return {
    replies,
    editDraft: onEditDraft
      ? { key: 'edit_draft', icon: Pencil, label: t('edit_draft'), title: t('tooltips.edit_draft'), run: () => onEditDraft() }
      : null,
    previous: { key: 'previous', icon: ChevronLeft, label: t('previous'), title: t('tooltips.previous'), run: onNavigatePrev },
    next: { key: 'next', icon: ChevronRight, label: t('next'), title: t('tooltips.next'), run: onNavigateNext },
  };
}
