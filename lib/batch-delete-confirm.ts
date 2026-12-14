import { confirmMailRemoval, type ConfirmFn, type RemovalConfirmT } from '@/lib/mail-removal-confirm';
import { shouldConfirmBulkDelete } from '@/stores/email/deletes';

type Translate = (key: string, values?: Record<string, string | number>) => string;

/**
 * Asks before the ticked rows are deleted. A delete for good (Trash, Junk
 * with "permanently delete junk", the "Delete permanently" setting) or
 * "Confirm bulk delete" asks the batch question, in one wording for a delete
 * for good (mail-p3-5); otherwise "Confirm before deleting" may ask
 * (confirmMailRemoval). Resolves true when the delete may go ahead.
 *
 * `t` is the root translator, `tRemove` the `email_list.confirm_remove` one.
 */
export async function confirmBatchDelete(options: {
  count: number;
  permanent: boolean;
  folder: { role?: string | null } | undefined;
  confirm: ConfirmFn;
  t: Translate;
  tRemove: RemovalConfirmT;
}): Promise<boolean> {
  const { count, permanent, folder, confirm, t, tRemove } = options;
  if (!shouldConfirmBulkDelete(folder)) return confirmMailRemoval('delete', count, confirm, tRemove);
  return confirm({
    title: permanent
      ? t('mail_p3_actions.delete_forever_batch_title', { count })
      : t('email_list.batch_actions.delete_confirm_title'),
    message: permanent
      ? t('mail_p3_actions.delete_forever_batch_message', { count })
      : t('email_list.batch_actions.delete_confirm_message', { count }),
    confirmText: permanent
      ? t('reader_actions.delete_forever')
      : t('email_list.batch_actions.delete'),
    variant: 'destructive',
  });
}
