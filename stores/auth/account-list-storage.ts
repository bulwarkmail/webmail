import type { AccountEntry } from '@/stores/account-store';
import { slotSignIns } from '@/lib/auth/slot-sign-ins';
import { sameJson } from '@/lib/same-json';

/**
 * The stored account list, which every window of this browser writes. A window reads it
 * once, when it loads, so its own list may be older than what is stored. Each write
 * therefore puts only what this window changed since its last one into the stored list:
 * accounts another window added stay, those it removed stay away, and so do its default
 * account, order, names and colours.
 */

export interface AccountList {
  accounts: AccountEntry[];
  activeAccountId: string | null;
  defaultAccountId: string | null;
}

interface SignedIn {
  id: string;
  signInId?: string;
}

const idsOf = (accounts: AccountEntry[]) => accounts.map((account) => account.id);

/** `stored` with what changed from `before` to `now`. `signedIn`: whose sign-ins stand (lib/auth/slot-sign-ins.ts). */
export function mergeAccountList(before: AccountList, now: AccountList, stored: AccountList, signedIn: readonly SignedIn[]): AccountList {
  const knownBefore = new Map(before.accounts.map((account) => [account.id, account]));
  const here = new Map(now.accounts.map((account) => [account.id, account]));
  const there = new Map(stored.accounts.map((account) => [account.id, account]));
  const standing = (id: string) => signedIn.find((entry) => entry.id === id);

  const merged = new Map<string, AccountEntry>();
  for (const theirs of stored.accounts) {
    const old = knownBefore.get(theirs.id);
    const mine = here.get(theirs.id);
    if (!mine) {
      // Removed here, unless it signed in again in another window since.
      const signIn = theirs.signInId !== old?.signInId && standing(theirs.id)?.signInId === theirs.signInId;
      if (!old || signIn) merged.set(theirs.id, theirs);
      continue;
    }
    const changed = Object.fromEntries([...new Set([...Object.keys(mine), ...Object.keys(old ?? {})])]
      .map((key) => key as keyof AccountEntry)
      .filter((key) => !old || !sameJson(mine[key], old[key]))
      .map((key) => [key, mine[key]]));
    merged.set(theirs.id, { ...theirs, ...changed });
  }
  for (const mine of now.accounts) {
    if (there.has(mine.id)) continue;
    // New here, or gone in another window. From before sign-ins had an id nothing tells: it stays.
    if (!knownBefore.has(mine.id) || !mine.signInId || standing(mine.id)) merged.set(mine.id, mine);
  }

  // The order chosen here, when it changed here; what this window doesn't know comes last.
  const common = (accounts: AccountEntry[], other: Map<string, unknown>) => idsOf(accounts).filter((id) => other.has(id));
  const reordered = !sameJson(common(now.accounts, knownBefore), common(before.accounts, here));
  const order = reordered ? [...idsOf(now.accounts), ...idsOf(stored.accounts)] : [...idsOf(stored.accounts), ...idsOf(now.accounts)];
  const accounts = [...new Set(order)].flatMap((id) => merged.get(id) ?? []);

  const pick = (key: 'activeAccountId' | 'defaultAccountId') => {
    const [chosen, other] = now[key] === before[key] ? [stored[key], now[key]] : [now[key], stored[key]];
    return chosen === null || merged.has(chosen) ? chosen : [other, accounts[0]?.id ?? null].find((id) => id !== null && merged.has(id)) ?? null;
  };
  const defaultAccountId = pick('defaultAccountId');
  return {
    accounts: accounts.map((account) => (account.isDefault === (account.id === defaultAccountId) ? account : { ...account, isDefault: account.id === defaultAccountId })),
    activeAccountId: pick('activeAccountId'),
    defaultAccountId,
  };
}

const EMPTY: AccountList = { accounts: [], activeAccountId: null, defaultAccountId: null };

function parse(text: string | null): { state: AccountList } | null {
  try {
    const value = JSON.parse(text ?? 'null') as { state?: Partial<AccountList> } | null;
    if (!value || !Array.isArray(value.state?.accounts)) return null;
    return { ...value, state: { ...EMPTY, ...value.state } as AccountList };
  } catch {
    return null;
  }
}

type TextStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** `storage` for the account store (createJSONStorage): what it is given to write is merged into what is there. */
export function accountListStorage(storage: TextStorage): TextStorage {
  // This window's own list as it last read or wrote it, not what the merge made of it.
  let last = EMPTY;
  return {
    getItem: (key) => {
      const text = storage.getItem(key);
      last = parse(text)?.state ?? EMPTY;
      return text;
    },
    setItem: (key, text) => {
      const next = parse(text);
      if (!next) {
        storage.setItem(key, text);
        return;
      }
      const stored = parse(storage.getItem(key))?.state ?? EMPTY;
      storage.setItem(key, JSON.stringify({ ...next, state: mergeAccountList(last, next.state, stored, slotSignIns()) }));
      last = next.state;
    },
    removeItem: (key) => {
      storage.removeItem(key);
      last = EMPTY;
    },
  };
}
