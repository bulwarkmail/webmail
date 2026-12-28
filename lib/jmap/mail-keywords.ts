/**
 * Keywords in the Bulwark layer: tag counts (Stalwart's keyword counts
 * where it has them, else a scan), keyword discovery and renaming, and the
 * unread counts of the category tabs.
 */
import { invoke, call, sendBatch, type Call } from "./core/batch";
import type { KeywordDiscoveryResult, KeywordInfo, KeywordMigration } from "./client-interface";
import { batched, itemsPerRequest } from "./core/request-limits";
import { KEYWORD_SEEN, keywordPointer } from "./patch-pointer";
import { debug } from "@/lib/debug";
import { jmapError, type JmapErrorInfo } from "./core/errors";
import { isServerSetKeyword } from "./server-keywords";
import type { ClientHost } from "./client-host";
import * as mail from "./core/mail";
import { answerAt, methodErrorOf, requireResult, resultOf } from "./core/calls";
import { DEFAULT_KEYWORD_SCAN_LIMIT, KEYWORDS_CAPABILITY } from "./email-list";
import { withCountsGiven } from "./tag-counts";

export class KeywordSteps {
  constructor(private readonly c: ClientHost) {}

  async getTagCounts(tagIds: string[], accountId?: string, excludeMailboxIds?: string[]): Promise<Record<string, { total: number; unread: number }>> {
    if (tagIds.length === 0) return {};
    const result: Record<string, { total: number; unread: number }> = {};
    const targetAccountId = accountId || this.c.accountId;
    if (this.#countsKeywords(targetAccountId)) {
      const counted = await this.#getTagCountsFromKeywords(tagIds, targetAccountId);
      if (counted) return counted;
    }
    const exclusion = excludeMailboxIds && excludeMailboxIds.length > 0
      ? [{ inMailboxOtherThan: excludeMailboxIds }]
      : [];

    const CALLS_PER_TAG = 2;
    const perRequest = itemsPerRequest(this.c.api.getMaxCallsInRequest(), CALLS_PER_TAG);
    // A count that didn't come (refused, or a dropped request) fails the call: read as 0 it showed a
    // wrong zero, while every caller keeps the count it had on a failure.
    let refused: JmapErrorInfo | undefined;

    for (const batch of batched(tagIds, perRequest)) {
      try {
        const methodCalls: Call[] = [];
        for (let i = 0; i < batch.length; i++) {
          const keyword = `$label:${batch[i]}`;
          // Total count for this tag
          methodCalls.push(call("Email/query", {
            accountId: targetAccountId,
            filter: exclusion.length > 0
              ? { operator: "AND", conditions: [{ hasKeyword: keyword }, ...exclusion] }
              : { hasKeyword: keyword },
            // limit 1, not 0: Stalwart treats 0 as "no limit" and returns every id.
            limit: 1,
            calculateTotal: true,
          }, `total_${i}`));
          // Unread count for this tag
          methodCalls.push(call("Email/query", {
            accountId: targetAccountId,
            filter: {
              operator: "AND",
              conditions: [
                { hasKeyword: keyword },
                { notKeyword: KEYWORD_SEEN },
                ...exclusion,
              ],
            },
            // limit 1, not 0: Stalwart treats 0 as "no limit" and returns every id.
            limit: 1,
            calculateTotal: true,
          }, `unread_${i}`));
        }

        const response = await sendBatch(this.c.backgroundTransport, methodCalls);

        for (let i = 0; i < batch.length; i++) {
          const totalResp = resultOf(answerAt(response, i * 2), "Email/query");
          const unreadResp = resultOf(answerAt(response, i * 2 + 1), "Email/query");
          if (!totalResp || !unreadResp) {
            refused ??= methodErrorOf(answerAt(response, totalResp ? i * 2 + 1 : i * 2)) ?? {};
            continue;
          }
          result[batch[i]] = {
            total: totalResp.total ?? 0,
            unread: unreadResp.total ?? 0,
          };
        }
      } catch (error) {
        console.error('Failed to get tag counts:', error);
        refused ??= { description: error instanceof Error ? error.message : undefined };
      }
    }

    if (refused) {
      const error = jmapError(`Failed to get tag counts: ${refused.description || refused.type || 'no answer'}`, refused);
      // What did arrive, for the caller to keep (countsGivenBefore).
      throw withCountsGiven(error, result);
    }
    return result;
  }
  /** Whether the server reports every keyword's total and unread in Keyword/get. */
  #countsKeywords(accountId: string): boolean {
    const capability = this.c.capabilities[KEYWORDS_CAPABILITY] as { supportsCounts?: unknown } | undefined;
    return capability?.supportsCounts === true && this.c.api.hasAccountCapability(KEYWORDS_CAPABILITY, accountId);
  }
  /**
   * Tag counts read from the server's own keyword counters: one Keyword/get
   * for every tag, where the query path costs two Email/query per tag.
   *
   * The counters cover the whole account, so `excludeMailboxIds` (#1156) is
   * not applied: a server that counts keywords answers for its own notion of
   * a tag's messages, and a gateway that maps tags to provider labels reports
   * the numbers the provider shows for the label. Returns null when the call
   * fails, so the caller can fall back to querying.
   */
  async #getTagCountsFromKeywords(
    tagIds: string[],
    accountId: string,
  ): Promise<Record<string, { total: number; unread: number }> | null> {
    try {
      const result = await invoke(this.c.backgroundTransport,
        call("Keyword/get", { accountId, ids: tagIds.map((id) => `$label:${id}`) }),
        { onError: 'empty', empty: undefined }, ["urn:ietf:params:jmap:core", KEYWORDS_CAPABILITY],
      );
      if (!Array.isArray(result?.list)) return null;
      // Keywords are case-insensitive (RFC 8621 4.1.1).
      const byId = new Map(result.list.map((k) => [k.id.toLowerCase(), k]));
      const counts: Record<string, { total: number; unread: number }> = {};
      for (const id of tagIds) {
        const keyword = byId.get(`$label:${id}`.toLowerCase());
        counts[id] = { total: keyword?.total ?? 0, unread: keyword?.unread ?? 0 };
      }
      return counts;
    } catch (error) {
      console.error('Failed to get tag counts from Keyword/get:', error);
      return null;
    }
  }
  /**
   * Every keyword the account's messages actually carry, and how many messages
   * carry each.
   *
   * JMAP has no "list the keywords in use" call - a keyword exists only as a
   * property of the messages bearing it - so the only way to find them is to
   * walk the message list and union what turns up. Each page is one request:
   * an Email/query for the next slice of ids and an Email/get back-referencing
   * it, asking for nothing but `keywords`.
   *
   * Counting here rather than following up with `getTagCounts` costs nothing
   * extra - the messages are already in hand - and counts whatever spelling the
   * keyword actually has, which a `$label:`-shaped count query cannot do for a
   * keyword still written the legacy way. The trade is that a count is only
   * over the messages walked, so it is a floor rather than a total whenever
   * `complete` is false.
   *
   * The walk is capped at `limit` messages because an account can hold far more
   * mail than is worth paging through for this; `complete` says whether the cap
   * (or an abort) cut the scan short, so a caller can say so rather than
   * present a partial answer as the whole truth. Reading is all this does, and
   * it stops at the first failed page instead of retrying - a scan that ends
   * early is reported as incomplete, which is exactly what it is.
   */
  async discoverKeywords(options?: {
    limit?: number;
    onProgress?: (scanned: number, total: number) => void;
    signal?: AbortSignal;
    /** Another account of this login, e.g. a group account (default: the own one). */
    accountId?: string;
  }): Promise<{ keywords: Record<string, number>; scanned: number; total: number; complete: boolean }> {
    const accountId = options?.accountId || this.c.accountId;
    const cap = Math.max(0, options?.limit ?? DEFAULT_KEYWORD_SCAN_LIMIT);
    const pageSize = Math.max(1, Math.min(500, this.c.api.getMaxObjectsInGet()));
    const keywords: Record<string, number> = {};
    let scanned = 0;
    let total = 0;
    let complete = false;

    while (scanned < cap) {
      if (options?.signal?.aborted) break;

      try {
        const response = await sendBatch(this.c.transport, [
          call("Email/query", {
            accountId,
            sort: [{ property: "receivedAt", isAscending: false }],
            limit: Math.min(pageSize, cap - scanned),
            position: scanned,
            calculateTotal: scanned === 0,
          }),
          call("Email/get", {
            accountId,
            "#ids": { resultOf: "0", name: "Email/query", path: "/ids" },
            properties: ["keywords"],
          }, "1"),
        ]);

        // A refused call is a failed page, not an empty one.
        const queryResponse = requireResult(response, "Email/query", "Failed to list the messages");
        const ids: string[] = queryResponse.ids || [];
        if (scanned === 0) total = queryResponse.total ?? 0;
        const getResponse = requireResult(response, "Email/get", "Failed to read the keywords", 1);

        const list = (getResponse.list || []) as Array<{ keywords?: Record<string, boolean> }>;
        for (const email of list) {
          for (const [keyword, isSet] of Object.entries(email.keywords || {})) {
            if (isSet) keywords[keyword] = (keywords[keyword] ?? 0) + 1;
          }
        }

        // Page by what the query returned, not by what the get did: a message
        // destroyed between the two lands in `notFound` and would otherwise
        // shift every later page by one and skip a message per gap.
        scanned += ids.length;
        options?.onProgress?.(scanned, Math.max(total, scanned));

        // A short page is the end of the list, however much `total` claimed.
        if (ids.length === 0 || ids.length < Math.min(pageSize, cap - (scanned - ids.length))) {
          complete = true;
          break;
        }
      } catch (error) {
        console.error('Failed to scan keywords:', error);
        break;
      }
    }

    return { keywords, scanned, total: Math.max(total, scanned), complete };
  }
  /**
   * Extension-facing keyword enumeration.
   *
   * A JMAP server can advertise a narrow capability that enumerates all cached
   * keywords in one request, including provider labels with no messages.
   * Servers without the capability retain the existing message walk as a
   * transparent fallback.
   */
  async getKeywords(options?: {
    limit?: number;
    onProgress?: (scanned: number, total: number) => void;
    signal?: AbortSignal;
  }): Promise<KeywordDiscoveryResult> {
    const supportsKeywordGet =
      this.c.api.hasCapability(KEYWORDS_CAPABILITY) &&
      this.c.api.hasAccountCapability(KEYWORDS_CAPABILITY);

    if (!supportsKeywordGet) {
      const scan = await this.discoverKeywords(options);
      // Stalwart 1.0 sets an attachment keyword on every message; it is not a
      // label anyone applied.
      const keywords = Object.fromEntries(
        Object.entries(scan.keywords).filter(([id]) => !isServerSetKeyword(id)),
      );
      const labels: KeywordInfo[] = Object.entries(keywords).map(([id, total]) => ({
        id,
        name: id.startsWith('$label:') ? id.slice('$label:'.length) : id,
        color: null,
        total,
        unread: 0,
        isProviderLabel: false,
        source: 'message',
      }));
      return { ...scan, keywords, labels };
    }

    if (options?.signal?.aborted) {
      return { keywords: {}, labels: [], scanned: 0, total: 0, complete: false };
    }

    const response = await sendBatch(this.c.transport, [call("Keyword/get", { accountId: this.c.accountId })],
      ["urn:ietf:params:jmap:core", KEYWORDS_CAPABILITY],
    );
    const [method, result] = answerAt(response) ?? [];
    if (method !== 'Keyword/get' || !Array.isArray(result?.list)) {
      const description = typeof result?.description === 'string' ? `: ${result.description}` : '';
      throw new Error(`JMAP Keyword/get failed${description}`);
    }

    const labels = (result.list as KeywordInfo[]).map((item) => ({ ...item }));
    const keywords = Object.fromEntries(labels.map((item) => [item.id, item.total]));
    const total = typeof result.totalEmails === 'number' ? result.totalEmails : 0;
    options?.onProgress?.(total, total);
    return { keywords, labels, scanned: total, total, complete: true };
  }
  /**
   * Per-tab unread counts for message-list category tabs. One Email/query
   * (limit 0, calculateTotal) per tab, batched into as few requests as the
   * server's method-call ceiling allows. Each entry's `filter` is the tab's
   * resolved FilterCondition/FilterOperator (null = no extra condition, i.e.
   * all unread in the mailbox).
   */
  async getCategoryUnreadCounts(
    mailboxId: string,
    tabs: Array<{ id: string; filter: Record<string, unknown> | null }>,
    accountId?: string,
  ): Promise<Record<string, number>> {
    if (tabs.length === 0) return {};
    const targetAccountId = accountId || this.c.accountId;
    const result: Record<string, number> = {};
    // As in getTagCounts: a count that didn't come fails the call.
    let refused: JmapErrorInfo | undefined;

    for (const batch of batched(tabs, this.c.api.getMaxCallsInRequest())) {
      try {
        const methodCalls: Call[] = batch.map((tab, i) => {
          const conditions: Record<string, unknown>[] = [
            { inMailbox: mailboxId },
            { notKeyword: KEYWORD_SEEN },
          ];
          if (tab.filter) conditions.push(tab.filter);
          return call("Email/query", {
            accountId: targetAccountId,
            filter: { operator: "AND", conditions },
            // limit 1, not 0: Stalwart treats 0 as "no limit" and returns every id.
            limit: 1,
            calculateTotal: true,
          }, `tab_${i}`);
        });

        const response = await sendBatch(this.c.backgroundTransport, methodCalls);
        for (let i = 0; i < batch.length; i++) {
          const counted = resultOf(answerAt(response, i), "Email/query");
          if (!counted) {
            refused ??= methodErrorOf(answerAt(response, i)) ?? {};
            continue;
          }
          result[batch[i].id] = counted.total ?? 0;
        }
      } catch (error) {
        console.error('Failed to get category tab counts:', error);
        refused ??= { description: error instanceof Error ? error.message : undefined };
      }
    }

    if (refused) throw jmapError(`Failed to get category tab counts: ${refused.description || refused.type || 'no answer'}`, refused);
    return result;
  }
  async migrateKeyword(oldKeyword: string, newKeyword: string): Promise<KeywordMigration> {
    // Query all email IDs that have the old keyword
    const seen = new Set<string>();
    const allIds: string[] = [];
    let position = 0;
    const batchSize = 100;
    // Positions only line up within one queryState (RFC 8620 section 5.5).
    // Mail arriving mid-walk shifts every later page, so a changed state
    // restarts the walk - bounded, since a busy mailbox could change forever.
    let queryState: string | undefined;
    let restarts = 0;
    const maxRestarts = 3;

    while (true) {
      const queryResult = await invoke(this.c.transport,
        call("Email/query", {
          accountId: this.c.accountId,
          filter: { hasKeyword: oldKeyword },
          limit: batchSize,
          position,
        }),
        { onError: 'throw', message: "Failed to list emails with the keyword", serverReason: 'description' },
      );
      const state = queryResult?.queryState as string | undefined;
      if (queryState === undefined) {
        queryState = state;
      } else if (state !== undefined && state !== queryState) {
        if (restarts >= maxRestarts) {
          // Carrying on would mix ids from states that no longer agree, and
          // retagging a message the tag has since been taken off is worse than
          // not retagging at all. Nothing has been written yet, so this is a
          // clean failure the caller can simply repeat.
          throw new Error("The mailbox kept changing while listing the messages to retag");
        }
        restarts++;
        queryState = state;
        seen.clear();
        allIds.length = 0;
        position = 0;
        continue;
      }

      const ids: string[] = queryResult?.ids || [];
      const fresh = ids.filter(id => !seen.has(id));
      for (const id of fresh) seen.add(id);
      allIds.push(...fresh);

      // A server may return fewer ids than the limit asked for (RFC 8620
      // section 5.5 lets it clamp), so a short page does not end the walk.
      // A page carrying nothing new under an unchanged state does: the walk
      // is not advancing, and continuing would loop for as long as the server
      // keeps answering. Position counts the server's own page, not the ids
      // this walk had not seen before.
      if (fresh.length === 0) break;
      position += ids.length;
    }

    if (allIds.length === 0) return { migrated: 0, refused: 0 };

    // Batch update: remove old keyword, add new keyword using per-property patches
    let migrated = 0;
    let refusals = 0;
    // A whole batch the server refused to take: it will not take the next one
    // either. A single message it refused: the rest of the mail is unaffected,
    // and only the reason is worth keeping.
    let stopped: Error | null = null;
    let refusal: Error | null = null;
    for (const batch of batched(allIds, this.c.api.getMaxObjectsInSet())) {
      if (stopped) {
        refusals += batch.length;
        continue;
      }

      const update: Record<string, Record<string, boolean | null>> = {};
      for (const id of batch) {
        update[id] = {
          [keywordPointer(oldKeyword)]: null,
          [keywordPointer(newKeyword)]: true,
        };
      }

      const response = await mail.sendEmailSet(this.c.transport, {
        accountId: this.c.accountId,
        update,
      });

      const [setMethod, setResult] = answerAt(response) ?? [];
      if (setMethod === "error") {
        stopped = new Error(setResult?.description || "Failed to migrate keyword");
        refusals += batch.length;
        continue;
      }
      // Email/set applies per message, so a refusal is never all-or-nothing:
      // throwing here would abandon messages this very call already migrated.
      // Report instead - a message deleted since the query (notFound) is
      // nothing to report, any other refusal leaves the old keyword in place
      // on mail the caller would otherwise treat as migrated.
      const notUpdated = (setResult?.notUpdated || {}) as Record<string, { type?: string; description?: string }>;
      const failed = Object.entries(notUpdated);
      const refused = failed.filter(([, error]) => error?.type !== 'notFound');
      if (refused.length > 0) {
        debug.warn('keywords', 'Keyword migration refused for', refused.length, 'message(s):', refused[0][1]);
        refusal = refusal || new Error(refused[0][1]?.description || refused[0][1]?.type || "Failed to migrate keyword");
      }
      refusals += refused.length;
      migrated += batch.length - failed.length;
    }

    // Nothing moved: the caller must not rename the tag over messages that all
    // kept the old keyword. Something moved: that is a partial migration the
    // caller reports, not an error - the messages that did move are migrated
    // and renaming the definition is what keeps them named.
    if (migrated === 0 && (stopped || refusal)) throw (stopped || refusal) as Error;

    return { migrated, refused: refusals };
  }
}
