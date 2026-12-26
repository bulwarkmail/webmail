import type { Email } from '@/lib/jmap/types';

/**
 * The account and login `row` is stamped with, for messages of its
 * conversation: the server sends none, and an action on one of them goes by
 * these. A row of one account's folder has none, and gives none.
 */
export function sourceStamps(row: Email): Pick<Email, 'accountId' | 'accountLabel' | 'sourceClientAccountId' | 'sourceAccountId'> {
  return {
    accountId: row.accountId,
    accountLabel: row.accountLabel,
    sourceClientAccountId: row.sourceClientAccountId,
    sourceAccountId: row.sourceAccountId,
  };
}
