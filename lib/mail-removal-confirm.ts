import { useSettingsStore } from '@/stores/settings-store';
import { isFullCatalogReady, waitForFullCatalog } from '@/i18n/catalog-ready';

/** Asks and resolves with the answer: useConfirmDialog's, or a question in the page (components/email/mail-ask). */
export type ConfirmFn = (options: {
  title: string;
  message: string;
  confirmText?: string;
  variant?: 'default' | 'destructive';
  /** The message asks by itself: a question in the page leaves the title out. */
  messageOnly?: boolean;
}) => Promise<boolean>;

/** `t` of the `remove_questions` namespace. */
export type RemovalConfirmT = (key: string, values: { count: number; folder?: string }) => string;

/**
 * The question of confirmMailRemoval for one conversation row (its Delete or
 * Archive button, a swipe, its menu): one item, asked about as a conversation,
 * as its toast then names it ("1 conversation moved to Trash"), not as a batch
 * of emails.
 */
export async function confirmConversationRemoval(
  kind: 'delete' | 'archive',
  confirm: ConfirmFn,
  t: RemovalConfirmT,
  /** A sentence more for the message (how many of the user's Sent copies go too). */
  more?: string,
  /** What the question says happens, in place of the move to the Trash (its messages leaving the Trash). */
  message?: string,
  /** When the conversation only leaves Trash/Junk and stays in another folder (#2174). */
  leaveFolder?: string,
): Promise<boolean> {
  const settings = useSettingsStore.getState();
  if (!(kind === 'delete' ? settings.confirmDelete : settings.confirmArchive)) return true;
  if (!isFullCatalogReady()) await waitForFullCatalog();
  if (kind === 'delete' && leaveFolder) {
    return confirm({
      title: t('leave_title', { count: 1, folder: leaveFolder }),
      message: [message ?? t('leave_line', { count: 1, folder: leaveFolder }), more].filter(Boolean).join(' '),
      confirmText: t('remove', { count: 1 }),
      variant: 'default',
    });
  }
  return confirm({
    title: t(`${kind}_conversation_title`, { count: 1 }),
    message: [message ?? t(`${kind}_conversation_message`, { count: 1 }), more].filter(Boolean).join(' '),
    confirmText: t(kind, { count: 1 }),
    variant: kind === 'delete' ? 'destructive' : 'default',
  });
}

/**
 * Asks before messages are deleted or archived when the user turned on
 * "Confirm before deleting" or "Confirm before archiving" (Settings >
 * Accessibility; WCAG 3.3.4). Applies to single messages and keyboard
 * shortcuts as well as selections. Resolves true when the action may go
 * ahead: the setting is off, or the user confirmed.
 *
 * A permanent delete has its own, stronger question; ask this one only when
 * no other confirmation is shown, so nobody is asked twice.
 */
export async function confirmMailRemoval(
  kind: 'delete' | 'archive',
  count: number,
  confirm: ConfirmFn,
  t: RemovalConfirmT,
  /** What the question says happens, in place of the move to the Trash (a message leaving the Trash). */
  message?: string,
  /** When the message(s) only leave Trash/Junk and stay in another folder (#2174). */
  leaveFolder?: string,
): Promise<boolean> {
  const settings = useSettingsStore.getState();
  if (!(kind === 'delete' ? settings.confirmDelete : settings.confirmArchive)) return true;
  if (count <= 0) return true;
  if (!isFullCatalogReady()) await waitForFullCatalog();
  if (kind === 'delete' && leaveFolder) {
    return confirm({
      title: t('leave_title', { count, folder: leaveFolder }),
      message: message ?? t('leave_line', { count, folder: leaveFolder }),
      confirmText: t('remove', { count }),
      variant: 'default',
    });
  }
  return confirm({
    title: t(`${kind}_title`, { count }),
    message: message ?? t(`${kind}_message`, { count }),
    confirmText: t(kind, { count }),
    variant: kind === 'delete' ? 'destructive' : 'default',
  });
}
