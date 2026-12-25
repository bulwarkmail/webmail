import { stripLocalAccountPrefix } from '@/lib/cross-account-ids';

/**
 * A yes or no the user picked for some calendars or address books, kept with
 * the synced settings: login (AccountEntry.id) -> the item's id within that
 * login -> the choice. An item without an entry follows its default.
 */
export type LoginChoices = Record<string, Record<string, boolean>>;

interface Item {
  id: string;
  localAccountId?: string;
}

/** Where `item`'s choice is kept; `login` names the login of an item without a prefix. */
export function choiceKeyOf(item: Item, login: string | null | undefined): { login: string; key: string } | null {
  const owner = item.localAccountId ?? login;
  return owner ? { login: owner, key: stripLocalAccountPrefix(item.id, item.localAccountId) } : null;
}

/** The user's choice for `item`, or undefined when there is none. */
export function loginChoiceOf(choices: LoginChoices, item: Item, login: string | null | undefined): boolean | undefined {
  const at = choiceKeyOf(item, login);
  return at ? choices[at.login]?.[at.key] : undefined;
}

/** `choices` with `choice` for `item`. */
export function withLoginChoice(choices: LoginChoices, item: Item, login: string | null, choice: boolean): LoginChoices {
  const at = choiceKeyOf(item, login);
  if (!at || choices[at.login]?.[at.key] === choice) return choices;
  return { ...choices, [at.login]: { ...choices[at.login], [at.key]: choice } };
}

/** Choices from storage, a synced blob or a file: anything malformed is dropped. */
export function sanitizeLoginChoices(value: unknown): LoginChoices {
  const out: LoginChoices = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [login, map] of Object.entries(value)) {
    if (login === '__proto__' || login.length > 320 || !map || typeof map !== 'object' || Array.isArray(map)) continue;
    const entries = Object.entries(map).filter(([key, choice]) => key !== '__proto__' && key.length <= 400 && typeof choice === 'boolean');
    if (entries.length > 0) out[login] = Object.fromEntries(entries) as Record<string, boolean>;
  }
  return out;
}
