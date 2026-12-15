import { jmapErrorType } from './core/errors';

/**
 * A listing across JMAP accounts where at least one account couldn't answer.
 * It carries what the others gave. An account that failed isn't an account
 * with nothing in it, so the caller keeps what it had for that one.
 */
export class PartialAccountsError<T> extends Error {
  constructor(
    readonly items: T[],
    readonly failedAccountIds: string[],
    readonly primaryAccountId: string,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : 'An account could not answer');
    this.name = 'PartialAccountsError';
  }
}

/**
 * Whether a method error from a shared account means it grants this user no
 * access to that kind of data at all. Stalwart lists capabilities on a shared
 * account that its shares don't cover, so the fan-outs over shared accounts
 * probe on suspicion and this is the expected answer: nothing there, not a
 * failure. Stalwart 1.0 answers `accountNotSupportedByMethod` for an account
 * that only shared a mail folder, where 0.16 says `forbidden` ("You do not
 * have access to account ...").
 */
export function isAccountAccessDenial(type: string | undefined, message: string | undefined): boolean {
  if (type) return type === 'forbidden' || type === 'accountNotFound' || type === 'accountNotSupportedByMethod';
  // An answer that lost its type on the way: only 0.16's wording says it.
  return /not have access/i.test(message ?? '');
}

/** isAccountAccessDenial for a thrown error. */
export function deniesAccountAccess(error: unknown): boolean {
  return isAccountAccessDenial(jmapErrorType(error), error instanceof Error ? error.message : undefined);
}

/** By name: `instanceof` fails across Next's bundle copies. */
export function partialAccounts<T>(error: unknown): PartialAccountsError<T> | null {
  return error instanceof Error && error.name === 'PartialAccountsError' ? error as PartialAccountsError<T> : null;
}

/** What to show after a partial listing: the answers, and what's held for the accounts that failed. */
export function withFailedAccountsKept<T extends { accountId?: string }>(partial: PartialAccountsError<T>, held: readonly T[]): T[] {
  const failed = new Set(partial.failedAccountIds);
  return [...partial.items, ...held.filter((item) => failed.has(item.accountId ?? partial.primaryAccountId))];
}
