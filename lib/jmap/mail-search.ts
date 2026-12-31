/**
 * Searching mail in the Bulwark layer: the server search merged with what
 * offline mode holds on the device, and search snippets fetched after the
 * rows.
 */
import { invoke, call, sendBatch, type Call } from "./core/batch";
import type { Email } from "./types";
import type { SearchEmailsResult, SearchRequestOptions } from "./client-interface";
import { attachSearchSnippets, filterHasSnippetTerms, snippetFilterFor, type SearchSnippetResult } from "@/lib/search-snippet";
import { textConditions, textFilter } from "./search-utils";
import { filterForServer } from "./word-starts";
import { filterHasTextTerms, LocalSearchMerge, mailboxesFitFilter } from "./search-merge";
import { debug } from "@/lib/debug";
import type { ClientHost } from "./client-host";
import { type JmapResponse } from "./core/protocol";
import { answerAt, assertQuerySucceeded } from "./core/calls";
import { getOfflineHooks } from "./offline-hooks";
import { EMAIL_LIST_PROPERTIES, applyListAuthenticationResults, computeHasMore, namespaceMailboxIds } from "./email-list";
import { askerOf, markAnswer } from './core/origin';

export class MailSearchSteps {
  constructor(private readonly c: ClientHost) {}

  private readonly searchMerge = new LocalSearchMerge();
  private readonly paletteSearchMerge = new LocalSearchMerge({ graceMs: 200 });
  private searchSnippetUnsupported = false;
  async searchEmails(query: string, mailboxId?: string, accountId?: string, limit: number = 50, position: number = 0, options: SearchRequestOptions = {}): Promise<SearchEmailsResult> {
    // The JMAP "text" filter searches from, to, cc, bcc, subject and body.
    // Quoted phrases and `word*` prefixes go out as conditions of their
    // own (see splitSearchText). inMailbox joins them in the same AND: a
    // FilterOperator cannot also carry property keys.
    const filter: Record<string, unknown> = mailboxId
      ? { operator: "AND", conditions: [{ inMailbox: mailboxId }, ...textConditions(query)] }
      : textFilter(query);
    return this.#searchWithLocal(filter, accountId, limit, position, options);
  }
  /**
   * A search on the server, merged with what the local store finds (see
   * search-merge.ts). Without a store for this client, or when the request
   * would be answered on this device anyway, it's the server's answer alone.
   */
  #searchWithLocal(
    asked: Record<string, unknown>,
    accountId: string | undefined,
    limit: number,
    position: number,
    options: SearchRequestOptions,
  ): Promise<SearchEmailsResult> {
    const filter = filterForServer(this.c.api, asked, accountId || this.c.accountId);
    const server = (at: number) => this.#serverSearch(filter, accountId, limit, at, options);
    const hooks = getOfflineHooks();
    const searchLocal = hooks?.searchLocal;
    if (!searchLocal || this.c.offlineOnly || hooks.skipNetwork(this.c.api) || !filterHasTextTerms(filter)) {
      return server(position);
    }
    const targetAccountId = accountId || this.c.accountId;
    const merge = options.palette ? this.paletteSearchMerge : this.searchMerge;
    return merge.run({
      key: JSON.stringify([accountId ?? null, filter]),
      limit,
      position,
      server,
      local: async (at) => {
        // No snippets here: excerpting every hit is the slow part, and most of
        // them are the server's to show. See localSnippets.
        const calls = this.#searchCalls(targetAccountId, filter, limit, at, true);
        const answer = await searchLocal.call(hooks, this.c.api, calls);
        // Not through the core's request, which says where its messages were read.
        return answer ? this.#searchResultFrom(markAnswer(askerOf(this.c.api), calls, answer as JmapResponse), accountId, limit, at) : null;
      },
      verify: (rows) => this.#currentSearchRows(rows, filter, accountId),
      localSnippets: async (ids) => {
        if (!filterHasSnippetTerms(filter)) return null;
        const answer = await searchLocal.call(hooks, this.c.api, [
          call("SearchSnippet/get", { accountId: targetAccountId, filter: snippetFilterFor(filter), emailIds: ids }, "snippets"),
        ]);
        return answer ? this.#searchSnippetsFrom(answer as JmapResponse) ?? null : null;
      },
      deferSnippets: options.deferSnippets,
    });
  }
  /**
   * The server's copies of rows only the local store found, without those it
   * no longer has or has outside the filter's folders. The filter is checked
   * before the ids get their shared-account namespace, since it has bare ones.
   */
  async #currentSearchRows(rows: Email[], filter: Record<string, unknown>, accountId: string | undefined): Promise<Email[]> {
    const result = await invoke(this.c.transport,
      call("Email/get", {
        accountId: accountId || this.c.accountId,
        ids: rows.map((row) => row.id),
        properties: [...EMAIL_LIST_PROPERTIES],
      }),
      { onError: 'throw', message: "Failed to get emails", serverReason: true },
    );
    const list = applyListAuthenticationResults((result.list || []) as Email[])
      .filter((email) => mailboxesFitFilter(filter, email.mailboxIds));
    if (accountId && accountId !== this.c.accountId) namespaceMailboxIds(list, accountId);
    return list;
  }
  #searchCalls(
    targetAccountId: string,
    filter: Record<string, unknown>,
    limit: number,
    position: number,
    deferSnippets: boolean | undefined,
  ): Call[] {
    // Searching all folders with no criteria yields an empty FilterCondition,
    // which servers reject; omit the key entirely to mean "no filter".
    const hasFilter = Object.keys(filter).length > 0;
    return [
      call("Email/query", {
        accountId: targetAccountId,
        ...(hasFilter ? { filter } : {}),
        sort: [{ property: "receivedAt", isAscending: false }],
        limit,
        position,
        calculateTotal: true,
      }),
      call("Email/get", {
        accountId: targetAccountId,
        "#ids": { resultOf: "0", name: "Email/query", path: "/ids" },
        properties: [...EMAIL_LIST_PROPERTIES],
      }, "1"),
      ...(deferSnippets ? [] : [this.#searchSnippetCall(targetAccountId, hasFilter ? filter : undefined)]),
    ];
  }
  #searchResultFrom(response: JmapResponse, accountId: string | undefined, limit: number, position: number): SearchEmailsResult {
    assertQuerySucceeded(response, 'Search');

    const queryResponse = answerAt(response)?.[1];
    const emails = applyListAuthenticationResults((answerAt(response, 1)?.[1]?.list || []) as Email[]);
    emails.sort((a: Email, b: Email) =>
      new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime()
    );
    const total = queryResponse?.total || 0;
    const hasMore = computeHasMore(position, emails.length, total, limit);
    attachSearchSnippets(emails, this.#searchSnippetsFrom(response));

    // Mirror getEmails: emails fetched from a delegated/shared account carry
    // bare owner mailbox ids; namespace them to `${ownerId}:${id}` so they line
    // up with the namespaced ids the store holds for shared mailboxes. The
    // cross-account views (All mail / Unread / Starred) browse via
    // advancedSearchEmails, so they need this too. (#281 V3)
    if (accountId && accountId !== this.c.accountId) {
      namespaceMailboxIds(emails, accountId);
    }
    return { emails, hasMore, total };
  }
  async #serverSearch(
    filter: Record<string, unknown>,
    accountId: string | undefined,
    limit: number,
    position: number,
    options: SearchRequestOptions,
  ): Promise<SearchEmailsResult> {
    try {
      const targetAccountId = accountId || this.c.accountId;
      const hasFilter = Object.keys(filter).length > 0;
      const response = await sendBatch(this.c.transport, this.#searchCalls(targetAccountId, filter, limit, position, options.deferSnippets));
      const result = this.#searchResultFrom(response, accountId, limit, position);
      return { ...result, ...this.#deferredSnippets(options, targetAccountId, hasFilter ? filter : undefined, result.emails) };
    } catch (error) {
      // Rethrow: an empty result would read as "No results found".
      console.error('Search failed:', error);
      throw error;
    }
  }
  /**
   * The SearchSnippet/get call (RFC 8621 §5) chained onto a search request,
   * or a Core/echo no-op when the filter has no term the server could
   * highlight (a purely structural filter yields empty snippets). Reads the
   * ids straight from the Email/query result, so it costs no extra round
   * trip; a failure of this call alone leaves the results without snippets.
   */
  #searchSnippetCall(accountId: string, filter: Record<string, unknown> | undefined): Call {
    if (this.searchSnippetUnsupported || !filter || !filterHasSnippetTerms(filter)) {
      return call("Core/echo", {}, "snippets");
    }
    return call("SearchSnippet/get", {
      accountId,
      filter: snippetFilterFor(filter),
      "#emailIds": { resultOf: "0", name: "Email/query", path: "/ids" },
    }, "snippets");
  }
  /**
   * With `deferSnippets`, the snippets of a result page as a request of their
   * own, already in flight. Chained onto the search they cost no round trip
   * but hold the whole response back while the server excerpts every hit,
   * several times longer than the query itself, so an interactive search
   * lists its results first and highlights them when this resolves. Never
   * rejects: a failure leaves the results without snippets, as it does when
   * chained.
   */
  #deferredSnippets(
    options: SearchRequestOptions,
    accountId: string,
    filter: Record<string, unknown> | undefined,
    emails: Email[],
  ): Pick<SearchEmailsResult, 'snippets'> {
    if (this.searchSnippetUnsupported || !options.deferSnippets || emails.length === 0 || !filter || !filterHasSnippetTerms(filter)) return {};
    const snippets = sendBatch(this.c.transport, [
      call("SearchSnippet/get", {
        accountId,
        filter: snippetFilterFor(filter),
        emailIds: emails.map((email) => email.id),
      }, "snippets"),
    ]).then((response) => this.#searchSnippetsFrom(response)).catch((error) => {
      debug.warn("jmap", "SearchSnippet/get failed:", error);
      return undefined;
    });
    return { snippets };
  }
  /** The SearchSnippet list of a search response, if the call succeeded. */
  #searchSnippetsFrom(response: JmapResponse): SearchSnippetResult[] | undefined {
    for (const [method, result, callId] of response.methodResponses ?? []) {
      if (callId !== "snippets") continue;
      if (method === "SearchSnippet/get") {
        return ((result as { list?: SearchSnippetResult[] })?.list) ?? undefined;
      }
      if (method === "error" && (result as { type?: string })?.type === "unknownMethod") {
        this.searchSnippetUnsupported = true;
      }
    }
    return undefined;
  }
  async advancedSearchEmails(
    filter: Record<string, unknown>,
    accountId?: string,
    limit: number = 50,
    position: number = 0,
    options: SearchRequestOptions = {},
  ): Promise<SearchEmailsResult> {
    return this.#searchWithLocal(filter, accountId, limit, position, options);
  }
}
