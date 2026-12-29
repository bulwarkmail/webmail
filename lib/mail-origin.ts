import { emailKeyFor } from "@/lib/thread-utils";
import { markOrigin, originByNumber, originOf, type MailOrigin } from "@/lib/jmap/core/origin";

export { mailOrigin, markOrigin, originOf, serverOf, type MailOrigin } from "@/lib/jmap/core/origin";

/**
 * The key an action is given for the message it is about: its row key and, for one without
 * stamps, where it was read from. Only singleEmailMatcher takes it apart; a row's own key stays emailKeyFor.
 */
export function actionKeyFor(email: Parameters<typeof emailKeyFor>[0]): string {
  const origin = email.sourceAccountId ? undefined : originOf(email);
  return origin ? `${emailKeyFor(email)}|${origin.n}` : emailKeyFor(email);
}

/** The row key and origin in an actionKeyFor key. */
export function splitActionKey(key: string): { rowKey: string; origin: MailOrigin | undefined } {
  const at = /\|(\d+)$/.exec(key);
  const origin = at ? originByNumber(Number(at[1])) : undefined;
  return origin ? { rowKey: key.slice(0, at!.index), origin } : { rowKey: key, origin: undefined };
}

/** Marks the rows a plugin hands back (copies, which lose the mark) as the ones they were made from. */
export function keepOrigins<T extends Parameters<typeof emailKeyFor>[0]>(given: T[], back: T[]): void {
  let byKey: Map<string, MailOrigin | undefined> | undefined;
  for (const email of back) {
    if (originOf(email)) continue;
    byKey ??= new Map(given.map((e) => [emailKeyFor(e), originOf(e)]));
    // A row the plugin made is of the list, too.
    const origin = byKey.get(emailKeyFor(email)) ?? (email.sourceAccountId || new Set(byKey.values()).size > 1 ? undefined : originOf(given[0]));
    if (origin) markOrigin(email, origin);
  }
}
