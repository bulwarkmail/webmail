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
 * failure. Stalwart answers `accountNotSupportedByMethod` for an account
 * that only shared a mail folder; `forbidden` and `accountNotFound` are the
 * other answers a JMAP server gives for an account it keeps from the user.
 */
export function isAccountAccessDenial(type: string | undefined): boolean {
  return type === 'forbidden' || type === 'accountNotFound' || type === 'accountNotSupportedByMethod';
}

/** isAccountAccessDenial for a thrown error. */
export function deniesAccountAccess(error: unknown): boolean {
  return isAccountAccessDenial(jmapErrorType(error));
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
