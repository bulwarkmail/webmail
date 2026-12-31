/**
 * Reading mail in the Bulwark layer: message lists with the keyword sort
 * probe for Stalwart #718, threads, drafts by thread, a message opened in
 * full with its cut-short body values refetched, and field queries.
 */
import { sendBatch, call, type Call } from "./core/batch";
import type { Attachment, Email, EmailPlace, Thread } from "./types";
import { batched } from "./core/request-limits";
import { scopedKeys } from "./scoped-ids";
import { KEYWORD_SEEN } from "./patch-pointer";
import { deferDraftThreads } from "@/lib/reply-drafts";
import { debug } from "@/lib/debug";
import type { ClientHost } from "./client-host";
import * as mail from "./core/mail";
import { type JmapMethodResponse } from "./core/protocol";
import { answerAt, assertQuerySucceeded, methodErrorMessage, methodErrorOf, requireResult, resultOf } from "./core/calls";
import { buildEmailSort, compareEmails, hasKeywordLevels, hasTextLevels, type KeywordSortPolarity, type SortLevel } from "@/lib/message-list-order";
import { authenticationResultsOnReceipt, isImportedMessage, parseAuthenticationResults, parseSpamAI, parseSpamLLM, parseSpamScore, spamHeaderOnReceipt } from "@/lib/email-headers";
import { bodyTextState, hasSeveralBodyParts } from "@/lib/body-parts";
import { addBodyMediaToAttachments, needsHtmlForPictures } from "./body-media-attachments";
import { filterForServer } from "./word-starts";
import { EMAIL_LIST_PROPERTIES, type JMAPEmailHeader, KEYWORD_SORT_PROBE_RETRY_MS, LIST_ATTACHMENT_BODY_PROPERTIES, OPEN_EMAIL_MAX_BODY_BYTES, TRUNCATED_BODY_REFETCH_MAX_BYTES, applyListAuthenticationResults, computeHasMore, draftThreadCalls, draftThreadsFrom, namespaceMailboxIds, threadCountsFrom } from "./email-list";

/**
 * The newest messages read as possible answers to one message. References
 * also brings the later messages of its conversation, from everyone; in a
 * conversation longer than this an early answer can be left out, and the
 * reader then says "You replied" without the date.
 */
const RESPONSE_CANDIDATES_LIMIT = 50;

/** Header fields RFC 8621 gives a structure, which have no asText form (lower case). */
const STRUCTURED_HEADERS = new Set([
  'from', 'sender', 'reply-to', 'to', 'cc', 'bcc', 'resent-from', 'resent-sender', 'resent-reply-to', 'resent-to', 'resent-cc', 'resent-bcc',
  'message-id', 'in-reply-to', 'references', 'resent-message-id', 'date', 'resent-date',
  'list-help', 'list-unsubscribe', 'list-subscribe', 'list-post', 'list-owner', 'list-archive',
]);

export class MailListSteps {
  constructor(private readonly c: ClientHost) {}

  // Per-account result of the keyword sort polarity probe (#718). `null` means
  // the probe was inconclusive (every message read, or unread) and is retried
  // after KEYWORD_SORT_PROBE_RETRY_MS; a determined value lives for the session.
  private keywordSortPolarity = new Map<string, { value: KeywordSortPolarity | null; at: number }>();
  private keywordSortProbes = new Map<string, Promise<KeywordSortPolarity>>();
  // Accounts whose server refused a hasKeyword comparator with unsupportedSort.
  private keywordSortUnsupported = new Set<string>();
  // Throws when the server does not answer: an empty result would read as
  // "these messages are gone", and callers would drop them from the list.
  async getSomeEmails(emailsId: string[], accountId?: string): Promise<Email[]> {
    const targetAccountId = accountId || this.c.accountId;
    if (!emailsId || emailsId.length === 0) {
      return [];
    }

    const emails: Email[] = [];

    for (const batchIds of batched(emailsId, this.c.api.getMaxObjectsInGet())) {
      const getResponse = await mail.getEmailObjects<Email>(this.c.transport, targetAccountId, batchIds, {
        properties: [...EMAIL_LIST_PROPERTIES],
      }, { onError: 'throw', message: 'Failed to get emails', serverReason: true });
      emails.push(...applyListAuthenticationResults(getResponse.list || []));
    }

    emails.sort((a: Email, b: Email) =>
      new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime()
    );

    if (accountId && accountId !== this.c.accountId) {
      namespaceMailboxIds(emails, accountId);
    }

    return emails;
  }
  /**
   * Attachment parts of the given emails, keyed by email id, for list-row
   * chips. Kept out of the list request on purpose: the server has to read
   * each message's whole raw blob to answer it (#1089), so callers should
   * ask only for the rows that are on screen and have `hasAttachment`.
   * Ids the server does not return are absent from the map.
   */
  async getEmailAttachments(emailIds: string[], accountId?: string): Promise<Map<string, Attachment[]>> {
    const targetAccountId = accountId || this.c.accountId;
    const result = new Map<string, Attachment[]>();
    for (const batchIds of batched(emailIds, this.c.api.getMaxObjectsInGet())) {
      const getResult = await mail.getEmailObjects<Pick<Email, "id" | "attachments" | "textBody" | "htmlBody">>(this.c.transport, targetAccountId, batchIds, {
        // The body lists come from the same parse as attachments and cost
        // nothing more; they hold Apple Mail's inline pictures (#1478).
        properties: ["id", "attachments", "textBody", "htmlBody"],
        bodyProperties: [...LIST_ATTACHMENT_BODY_PROPERTIES],
      }, { onError: 'throw', message: "Email/get for list attachments failed" });
      const list = getResult.list || [];
      await this.#readHtmlForPictures(list, targetAccountId);
      for (const email of list) result.set(email.id, addBodyMediaToAttachments(email).attachments ?? []);
    }
    return result;
  }
  /** Adds the HTML of the few messages where it decides which pictures are files. Without it those are left out. */
  async #readHtmlForPictures(list: Array<Pick<Email, "id" | "textBody" | "htmlBody" | "bodyValues">>, accountId: string): Promise<void> {
    const open = new Map(list.filter(needsHtmlForPictures).map((email) => [email.id, email]));
    if (open.size === 0) return;
    try {
      const answer = await mail.getEmailObjects<Pick<Email, "id" | "bodyValues">, null>(this.c.transport, accountId, [...open.keys()], {
        properties: ["id", "bodyValues"],
        fetchHTMLBodyValues: true,
        maxBodyValueBytes: 256000,
      }, { onError: 'empty', empty: null });
      for (const { id, bodyValues } of answer?.list ?? []) {
        // A reference may stand in what was cut off.
        const email = open.get(id);
        if (email && bodyValues && !Object.values(bodyValues).some((value) => value.isTruncated)) email.bodyValues = bodyValues;
      }
    } catch (error) {
      debug.warn('email', 'Could not read the HTML of messages with pictures:', error);
    }
  }
  /** Whether this server reads keyword sort the other way. Null until the client has probed it. */
  keywordSortInverted(accountId?: string): boolean | null {
    const polarity = this.keywordSortPolarity.get(accountId ?? this.c.accountId)?.value;
    return polarity ? polarity === 'inverted' : null;
  }
  /**
   * Sort properties the server advertises for Email/query on this account
   * (RFC 8621 §1.3 `emailQuerySortOptions`), or null when it doesn't say.
   */
  getEmailQuerySortOptions(accountId?: string): string[] | null {
    const id = accountId || this.c.accountId;
    const caps = this.c.session?.accounts?.[id]?.accountCapabilities?.["urn:ietf:params:jmap:mail"] as
      | { emailQuerySortOptions?: unknown }
      | undefined;
    const options = caps?.emailQuerySortOptions;
    return Array.isArray(options) ? options.filter((o): o is string => typeof o === "string") : null;
  }
  /**
   * Whether keyword comparators (hasKeyword) can be sent to this account's
   * server: not when it advertises a sort-option list without them, and not
   * after it has refused one with `unsupportedSort`. Unknown counts as yes.
   */
  #keywordSortSupported(accountId: string): boolean {
    if (this.keywordSortUnsupported.has(accountId)) return false;
    const options = this.getEmailQuerySortOptions(accountId);
    return options === null || options.includes("hasKeyword");
  }
  /**
   * Determines, once per account and session, which way the server reads
   * `isAscending` on hasKeyword comparators (see KeywordSortPolarity in
   * lib/message-list-order.ts). Two one-item queries with opposite
   * directions: if they return different messages both groups exist and the
   * keywords of the ascending winner settle the polarity; if they return the
   * same message the mailbox is homogeneous and the probe is inconclusive.
   * Any failure falls back to the RFC reading without caching a verdict.
   */
  #resolveKeywordSortPolarity(accountId: string): Promise<KeywordSortPolarity> {
    const cached = this.keywordSortPolarity.get(accountId);
    if (cached && (cached.value !== null || Date.now() - cached.at < KEYWORD_SORT_PROBE_RETRY_MS)) {
      return Promise.resolve(cached.value ?? "rfc");
    }
    const pending = this.keywordSortProbes.get(accountId);
    if (pending) return pending;
    const probe = this.#probeKeywordSortPolarity(accountId)
      .then((value) => {
        this.keywordSortPolarity.set(accountId, { value, at: Date.now() });
        return value ?? "rfc";
      })
      .catch((error) => {
        debug.warn("jmap", "Keyword sort polarity probe failed:", error);
        this.keywordSortPolarity.set(accountId, { value: null, at: Date.now() });
        return "rfc" as const;
      })
      .finally(() => {
        this.keywordSortProbes.delete(accountId);
      });
    this.keywordSortProbes.set(accountId, probe);
    return probe;
  }
  async #probeKeywordSortPolarity(accountId: string): Promise<KeywordSortPolarity | null> {
    const response = await sendBatch(this.c.transport, this.#keywordSortProbeCalls(accountId));
    return this.#readKeywordSortProbe(accountId, response.methodResponses ?? []);
  }
  /** The probe's three calls (see resolveKeywordSortPolarity). */
  #keywordSortProbeCalls(accountId: string): Call[] {
    const sortFor = (isAscending: boolean) => [
      { property: "hasKeyword", keyword: KEYWORD_SEEN, isAscending },
      { property: "receivedAt", isAscending: false },
    ];
    return [
      call("Email/query", { accountId, sort: sortFor(true), limit: 1 }, "asc"),
      call("Email/query", { accountId, sort: sortFor(false), limit: 1 }, "desc"),
      call("Email/get", {
        accountId,
        "#ids": { resultOf: "asc", name: "Email/query", path: "/ids" },
        properties: ["id", "keywords"],
      }, "get"),
    ];
  }
  /**
   * The probe's verdict from the responses to its three calls; null when it
   * was inconclusive. Throws when the probe failed.
   */
  #readKeywordSortProbe(accountId: string, responses: unknown[][]): KeywordSortPolarity | null {
    const response = { methodResponses: responses as JmapMethodResponse[] };
    const ascError = methodErrorOf(answerAt(response, 0));
    if (ascError) {
      if (ascError.type === "unsupportedSort") {
        this.keywordSortUnsupported.add(accountId);
        return "rfc";
      }
      throw new Error(ascError.description || "Email/query failed");
    }
    const ascIds = (answerAt(response, 0)?.[1]?.ids as string[] | undefined) ?? [];
    const descIds = (answerAt(response, 1)?.[1]?.ids as string[] | undefined) ?? [];
    if (ascIds.length === 0 || descIds.length === 0 || ascIds[0] === descIds[0]) return null;
    const first = ((answerAt(response, 2)?.[1]?.list as Email[] | undefined) ?? [])[0];
    if (!first || first.id !== ascIds[0]) return null;
    // Ascending put a $seen message first: the server sorts has-keyword first
    // on isAscending: true, the inverse of the RFC's false < true reading.
    return first.keywords?.[KEYWORD_SEEN] ? "inverted" : "rfc";
  }
  /**
   * The probe for the first list request of an account, riding on it: while
   * the polarity is unknown and no probe runs, the first list used to wait a
   * round trip for the probe before it could be asked for. The list is sorted
   * by a guess (Stalwart reads keyword sorts inverted, see
   * KeywordSortPolarity) and asked again only when the verdict differs.
   * `settle` records the verdict from the probe's responses and returns the
   * polarity the list must use; `abandon` frees a probe whose request failed.
   */
  #keywordSortProbeRider(accountId: string): {
    guess: KeywordSortPolarity;
    calls: Call[];
    settle: (responses: unknown[][]) => KeywordSortPolarity;
    abandon: () => void;
  } | null {
    if (this.keywordSortPolarity.has(accountId) || this.keywordSortProbes.has(accountId)) return null;
    // The list's three calls and the probe's three.
    if (this.c.api.getMaxCallsInRequest() < 6) return null;
    let finish: (value: KeywordSortPolarity) => void = () => {};
    this.keywordSortProbes.set(accountId, new Promise<KeywordSortPolarity>((resolve) => { finish = resolve; }));
    const done = (value: KeywordSortPolarity) => {
      this.keywordSortProbes.delete(accountId);
      finish(value);
    };
    return {
      guess: this.c.api.hasAccountCapability("urn:stalwart:jmap", accountId) ? "inverted" : "rfc",
      calls: this.#keywordSortProbeCalls(accountId),
      settle: (responses) => {
        let value: KeywordSortPolarity | null;
        try {
          value = this.#readKeywordSortProbe(accountId, responses);
        } catch (error) {
          debug.warn("jmap", "Keyword sort polarity probe failed:", error);
          value = null;
        }
        this.keywordSortPolarity.set(accountId, { value, at: Date.now() });
        done(value ?? "rfc");
        return value ?? "rfc";
      },
      abandon: () => done("rfc"),
    };
  }
  /** The Email/query sort for a folder view, with the server's polarity applied. */
  async #buildListSort(accountId: string, pinnedFirst: boolean, order: SortLevel[]): Promise<{ sort: ReturnType<typeof buildEmailSort>; keywordSortSupported: boolean }> {
    if (!hasKeywordLevels(order, pinnedFirst)) {
      return { sort: buildEmailSort(order), keywordSortSupported: true };
    }
    if (!this.#keywordSortSupported(accountId)) {
      return { sort: buildEmailSort(order, { pinnedFirst, keywordSortSupported: false }), keywordSortSupported: false };
    }
    const polarity = await this.#resolveKeywordSortPolarity(accountId);
    return { sort: buildEmailSort(order, { pinnedFirst, polarity }), keywordSortSupported: true };
  }
  // Throws when the page cannot be read. Answering with an empty page made a
  // failed refresh empty the list, and callers could not tell it from an
  // empty folder.
  async getEmails(mailboxId?: string, accountId?: string, limit: number = 50, position: number = 0, hasKeyword?: string, pinnedFirst?: boolean, extraFilter?: Record<string, unknown>, order: SortLevel[] = []): Promise<{ emails: Email[], hasMore: boolean, total: number, state?: string, threadCounts?: Record<string, number>, draftThreads?: Record<string, string> }> {
    const targetAccountId = accountId || this.c.accountId;
    const simple: { inMailbox?: string; hasKeyword?: string } = {};
    if (mailboxId) {
      simple.inMailbox = mailboxId;
    }
    if (hasKeyword) {
      simple.hasKeyword = hasKeyword;
    }
    // `extraFilter` is an arbitrary FilterCondition/FilterOperator ANDed
    // into the view - the message-list category tabs' search contract.
    const filter: Record<string, unknown> = extraFilter
      ? {
          operator: "AND",
          conditions: [
            ...(Object.keys(simple).length > 0 ? [simple] : []),
            filterForServer(this.c.api, extraFilter, targetAccountId),
          ],
        }
      : simple;
    // Pinned-first and the configured list order (#718) use the hasKeyword
    // sort comparator (RFC 8621 §4.4.2); every page of a view must use the
    // same sort or pagination tears, so the sort is built from settings the
    // same way on the first page, load-more and the push refresh.
    const rider = hasKeywordLevels(order, pinnedFirst === true) && this.#keywordSortSupported(targetAccountId)
      ? this.#keywordSortProbeRider(targetAccountId)
      : null;
    const built = rider
      ? { sort: buildEmailSort(order, { pinnedFirst, polarity: rider.guess }), keywordSortSupported: true }
      : await this.#buildListSort(targetAccountId, pinnedFirst === true, order);
    // The drafts' conversations ride along only where the server takes the
    // calls: the list, the drafts' three and the sort probe's.
    const withDraftThreads = !deferDraftThreads(this.c.api)
      && this.c.api.getMaxCallsInRequest() >= 6 + (rider?.calls.length ?? 0);
    const query = (sort: ReturnType<typeof buildEmailSort>, extra: Call[] = []) => sendBatch(this.c.transport, [
      call("Email/query", {
        accountId: targetAccountId,
        filter,
        sort,
        limit,
        position,
        calculateTotal: true,
      }),
      call("Email/get", {
        accountId: targetAccountId,
        "#ids": { resultOf: "0", name: "Email/query", path: "/ids" },
        properties: [...EMAIL_LIST_PROPERTIES],
      }, "1"),
      // The page's conversation sizes, off the thread ids the Email/get
      // returns (RFC 8620 §3.7 wildcard path): no second round trip, and the
      // list paints with its counts instead of re-rendering for them.
      call("Thread/get", {
        accountId: targetAccountId,
        "#ids": { resultOf: "1", name: "Email/get", path: "/list/*/threadId" },
      }, "2"),
      // The conversations the account's drafts belong to, for the list's
      // "Draft" marker (#1798): one keyword query for the whole page, its
      // size bounded by the number of drafts, in the same round trip.
      ...(withDraftThreads ? draftThreadCalls(targetAccountId) : []),
      ...extra,
    ]);

    let response: Awaited<ReturnType<typeof query>>;
    if (rider) {
      try {
        response = await query(built.sort, rider.calls);
      } catch (error) {
        rider.abandon();
        throw error;
      }
      // By call id: the probe's answers follow the list's three.
      const probeIds = new Set(rider.calls.map((call) => call[2]));
      const polarity = rider.settle((response.methodResponses ?? []).filter((r) => probeIds.has(r[2])));
      if (polarity !== rider.guess && !this.keywordSortUnsupported.has(targetAccountId)) {
        response = await query(buildEmailSort(order, { pinnedFirst, polarity }));
      }
    } else {
      response = await query(built.sort);
    }
    // A server that advertises nothing but refuses hasKeyword fails the whole
    // query. Remember that and retry once without the keyword comparators
    // rather than showing an empty folder.
    if (
      built.keywordSortSupported &&
      methodErrorOf(answerAt(response))?.type === "unsupportedSort"
    ) {
      this.keywordSortUnsupported.add(targetAccountId);
      response = await query(buildEmailSort(order, { pinnedFirst, keywordSortSupported: false }));
    }

    const queryResponse = answerAt(response, 0)?.[1];
    const getResponse = resultOf(answerAt(response, 1), "Email/get");

    if (getResponse) {
      const emails = applyListAuthenticationResults((getResponse.list || []) as Email[]);
      if (hasTextLevels(order) && this.keepsServerTextOrder(targetAccountId)) {
        // Stalwart 1.0's sender or subject collation, which the client
        // comparator would only disturb (see keepsServerTextOrder). Keep
        // the query's order: /get may return the objects in any order
        // (RFC 8620 section 5.1).
        const rank = new Map(((queryResponse?.ids ?? []) as string[]).map((id, i) => [id, i]));
        emails.sort((a, b) => (rank.get(a.id) ?? rank.size) - (rank.get(b.id) ?? rank.size));
      } else {
        // Sort client-side as safety net - some servers may not honour
        // the query sort for large mailboxes without additional filters.
        // Must mirror the query sort, or it would undo the configured order.
        emails.sort(compareEmails(order, { pinnedFirst }));
      }
      const total = queryResponse?.total || 0;
      const hasMore = computeHasMore(position, emails.length, total, limit);

      if (accountId && accountId !== this.c.accountId) {
        namespaceMailboxIds(emails, accountId);
      }

      // The Email collection state this page was read at; the store keeps
      // it so a later push can be applied with Email/changes.
      const state = typeof getResponse.state === 'string' ? getResponse.state : undefined;
      return {
        emails, hasMore, total, state,
        threadCounts: threadCountsFrom(answerAt(response, 2)),
        draftThreads: draftThreadsFrom(response.methodResponses),
      };
    }

    throw new Error(methodErrorMessage(response, 'Failed to get emails'));
  }
  /** The account's draft markers, read separately without holding up a folder page. */
  async getDraftThreads(accountId?: string): Promise<Record<string, string> | undefined> {
    const response = await sendBatch(this.c.backgroundTransport, draftThreadCalls(accountId || this.c.accountId));
    return draftThreadsFrom(response.methodResponses);
  }
  async getEmailsInMailbox(mailboxId: string): Promise<Email[]> {
    const allEmails: Email[] = [];
    let position = 0;
    const batchSize = 100;

    while (true) {
      const { emails, hasMore } = await this.getEmails(mailboxId, undefined, batchSize, position);
      allEmails.push(...emails);
      if (!hasMore || emails.length === 0) break;
      position += emails.length;
    }

    return allEmails;
  }
  /**
   * The message with its body, or null when the account has no such message.
   * By default a failed request (offline, a timeout, a server error, a method
   * error) also answers null. With `throwOnError` it throws instead, so a
   * reader can tell "not there" from "could not ask" (#2 of the end pass).
   */
  async getEmail(emailId: string, accountId?: string, options?: { throwOnError?: boolean }): Promise<Email | null> {
    try {
      const targetAccountId = accountId || this.c.accountId;

      const getResult = await mail.getEmailObjects<Email, null>(this.c.transport, targetAccountId, [emailId], {
        properties: [
          "id", "threadId", "mailboxIds", "keywords", "size",
          "receivedAt", "sentAt", "from", "to", "cc", "bcc", "replyTo",
          "subject", "preview", "textBody", "htmlBody", "bodyValues",
          "hasAttachment", "attachments", "messageId", "inReplyTo",
          "references", "headers", "bodyStructure", "blobId",
        ],
        fetchTextBodyValues: true,
        fetchHTMLBodyValues: true,
        fetchAllBodyValues: true,
        maxBodyValueBytes: OPEN_EMAIL_MAX_BODY_BYTES,
      }, options?.throwOnError
        ? { onError: 'throw', message: 'Email/get failed', serverReason: true }
        : { onError: 'empty', empty: null });
      if (!getResult) return null;

      const email = (getResult.list || [])[0];
      if (!email) return null;

      if (accountId && accountId !== this.c.accountId) {
        namespaceMailboxIds([email], accountId);
      }

      await this.refetchTruncatedBodyValues([email], targetAccountId);
      addBodyMediaToAttachments(email);

      if (email.headers) {
        await this.#parseEmailHeaders(email);
      }

      return email;
    } catch (error) {
      console.error('Failed to get email:', error);
      if (options?.throwOnError) throw error;
      return null;
    }
  }
  /**
   * Some header fields of a message, without its body: name (as asked) → its
   * values in order, decoded as text; a field the message lacks is left out.
   * Null when there is no such message.
   */
  async getEmailHeaders(emailId: string, names: readonly string[], accountId?: string): Promise<Record<string, string[]> | null> {
    // RFC 8621 allows asText only for unstructured fields; a server refuses
    // it for addresses, ids, dates and the List-* links (Stalwart does). Those
    // are read raw and unfolded.
    const raw = (name: string) => STRUCTURED_HEADERS.has(name.toLowerCase());
    const properties = names.map((name) => `header:${name}:${raw(name) ? 'asRaw' : 'asText'}:all`);
    const result = await mail.getEmailObjects<Record<string, unknown>, null>(this.c.transport, accountId || this.c.accountId, [emailId], {
      properties: ["id", ...properties],
    }, { onError: 'throw', message: 'Email/get failed', serverReason: true });
    const record = result?.list?.[0];
    if (!record) return null;
    const out: Record<string, string[]> = {};
    names.forEach((name, i) => {
      const values = record[properties[i]];
      if (Array.isArray(values)) {
        const texts = values.filter((v): v is string => typeof v === 'string')
          .map((v) => (raw(name) ? v.replace(/\r?\n(?=[ \t])/g, '').trim() : v));
        if (texts.length) out[name] = texts;
      }
    });
    return out;
  }

  async parseEmailBlob(blobId: string, accountId?: string): Promise<Email | null> {
    const result = await mail.parseEmailBlobs<Partial<Email>>(this.c.transport, accountId || this.c.accountId, [blobId], {
      // getEmail's, without what only a stored message has.
      properties: [
        "size", "sentAt", "from", "to", "cc", "bcc", "replyTo",
        "subject", "preview", "textBody", "htmlBody", "bodyValues",
        "hasAttachment", "attachments", "messageId", "inReplyTo",
        "references", "headers", "bodyStructure", "blobId",
      ],
      fetchTextBodyValues: true,
      fetchHTMLBodyValues: true,
      fetchAllBodyValues: true,
      maxBodyValueBytes: TRUNCATED_BODY_REFETCH_MAX_BYTES,
    }, { onError: 'throw', message: 'Failed to parse the message', serverReason: true });
    const parsed = result.parsed?.[blobId];
    if (!parsed) return null;
    const email = {
      ...parsed,
      id: blobId,
      blobId,
      threadId: '',
      mailboxIds: {},
      keywords: { [KEYWORD_SEEN]: true },
      receivedAt: parsed.sentAt || new Date().toISOString(),
      hasAttachment: !!parsed.hasAttachment,
      size: parsed.size ?? 0,
    } as Email;
    addBodyMediaToAttachments(email);
    // A message read from a file was never received by this server: whatever
    // its own Received and Authentication-Results lines say earns it nothing.
    if (email.headers) await this.#parseEmailHeaders(email, true);
    email.authenticationResultsOnReceipt = false;
    email.handedInHere = false;
    return email;
  }
  // The 256000-byte body cap keeps list/thread fetches fast for the common
  // case, but truncation lands mid-tag on large HTML bodies (e.g. a data:image
  // src cut in half), which drops the whole element and can render blank. Only
  // the parts actually shown to the user are checked — fetchAllBodyValues also
  // returns truncated text from attachment parts, which must not trigger a
  // refetch. See #884. In a body of several parts, one the server sent no text
  // for is asked for again as well.
  #hasTruncatedDisplayedBody(email: Email): boolean {
    if (!email.bodyValues) return false;
    const { truncated, missing } = bodyTextState(email);
    return truncated || (missing && hasSeveralBodyParts(email));
  }
  async refetchTruncatedBodyValues(emails: Email[], accountId: string): Promise<void> {
    const truncated = emails.filter((email) => this.#hasTruncatedDisplayedBody(email));
    if (truncated.length === 0) return;

    try {
      const refetchedById = new Map<string, Email['bodyValues']>();
      for (const batchIds of batched(truncated.map((email) => email.id), this.c.api.getMaxObjectsInGet())) {
        const refetchedBatch = await mail.getEmailObjects<Email, null>(this.c.transport, accountId, batchIds, {
          properties: ["id", "bodyValues"],
          fetchTextBodyValues: true,
          fetchHTMLBodyValues: true,
          fetchAllBodyValues: true,
          maxBodyValueBytes: TRUNCATED_BODY_REFETCH_MAX_BYTES,
        }, { onError: 'empty', empty: null });
        for (const refetched of refetchedBatch?.list || []) {
          refetchedById.set(refetched.id, refetched.bodyValues);
        }
      }

      for (const email of truncated) {
        const bodyValues = refetchedById.get(email.id);
        if (bodyValues) email.bodyValues = bodyValues;
      }
    } catch (error) {
      // Degrade to the already-truncated values - no new error path for callers.
      console.error('Failed to refetch truncated body values:', error);
    }
  }
  async #parseEmailHeaders(email: Email, fromFile = false): Promise<void> {
    let headersRecord: Record<string, string | string[]>;
    let orderedHeaders: JMAPEmailHeader[] | undefined;
    if (Array.isArray(email.headers)) {
      orderedHeaders = email.headers as unknown as JMAPEmailHeader[];
      // The record below loses the order between different header names,
      // which the receipt check needs.
      email.authenticationResultsOnReceipt = authenticationResultsOnReceipt(orderedHeaders);
      headersRecord = {};
      for (const header of orderedHeaders) {
        if (!header?.name || !header?.value) continue;
        const existing = headersRecord[header.name];
        if (existing) {
          headersRecord[header.name] = Array.isArray(existing)
            ? [...existing, header.value]
            : [existing, header.value];
        } else {
          headersRecord[header.name] = header.value;
        }
      }
      email.headers = headersRecord;
    } else {
      headersRecord = email.headers as Record<string, string | string[]>;
    }

    const authResultsHeader = headersRecord['Authentication-Results'];
    if (authResultsHeader) {
      // Only results the receiving server wrote give a verdict (#1740): any
      // other server's, the sender's own or an imported file's give none.
      if (email.authenticationResultsOnReceipt === true && !isImportedMessage(email) && !fromFile) {
        // Keep the headers apart and in message order: the topmost one is the
        // receiving server's own, the rest may be forged by the sender.
        email.authenticationResults = parseAuthenticationResults(authResultsHeader);
      } else {
        delete email.authenticationResults;
        email.authenticationResultsIgnored = true;
      }
    }

    delete email.spamScore;
    delete email.spamStatus;
    delete email.spamLLM;

    // Only spam/AI headers the receiving server wrote give a verdict (#2144,
    // see spamHeaderOnReceipt): the sender's own, those of an untrusted
    // server, or those in an imported message or file give none.
    if (orderedHeaders && !isImportedMessage(email) && !fromFile) {
      for (const headerName of ['X-Spam-Score', 'X-Spam-Status', 'X-Spam-Result', 'X-Rspamd-Score']) {
        const value = spamHeaderOnReceipt(orderedHeaders, headerName);
        if (!value) continue;
        const spamResult = parseSpamScore(value.trim());
        if (spamResult) {
          email.spamScore = spamResult.score;
          email.spamStatus = spamResult.status;
          break;
        }
      }

      const llmHeader = spamHeaderOnReceipt(orderedHeaders, 'X-Spam-LLM');
      if (llmHeader) {
        const llmResult = parseSpamLLM(llmHeader);
        if (llmResult) {
          email.spamLLM = llmResult;
        }
      }

      // Stalwart writes the AI verdict to X-Spam-AI since it replaced X-Spam-LLM.
      const aiHeader = spamHeaderOnReceipt(orderedHeaders, 'X-Spam-AI');
      if (aiHeader && !email.spamLLM) {
        const aiResult = parseSpamAI(aiHeader);
        if (aiResult) {
          email.spamLLM = aiResult;
        }
      }
    }
  }
  async getEmailFields(
    emailIds: string[],
    properties: string[],
    accountId?: string,
  ): Promise<Array<Record<string, unknown>>> {
    if (emailIds.length === 0) return [];
    const targetAccountId = accountId || this.c.accountId;
    const list: Array<Record<string, unknown>> = [];
    for (const batchIds of batched(emailIds, this.c.api.getMaxObjectsInGet())) {
      const result = await mail.getEmailObjects<Record<string, unknown>>(this.c.transport, targetAccountId, batchIds, {
        properties: ["id", ...properties],
      }, { onError: 'throw', message: 'Failed to get emails', serverReason: true });
      list.push(...(result.list || []));
    }
    return list;
  }
  /**
   * The folders each message is in right now, in the order asked: as `mailboxIds` names them, each
   * of `folderIds` with its role (null: it has none, or is gone); null for a message that is gone.
   * Only the server is asked, never the copy on the device. Throws unless all of it was answered:
   * every message, and every one of `folderIds`. Those are named, as a list of all folders can be
   * cut short.
   */
  async getEmailPlaces(emailIds: string[], folderIds: string[], accountId?: string): Promise<Array<EmailPlace | null>> {
    const target = accountId || this.c.accountId;
    const folders = [...new Set(folderIds.map((id) => (id.startsWith(`${target}:`) ? id.slice(target.length + 1) : id)))];
    const size = this.c.api.getMaxObjectsInGet();
    const calls = [
      ...batched(emailIds, size).map((ids) => ['Email/get', { accountId: target, ids, properties: ['id', 'mailboxIds'] }] as const),
      ...batched(folders, size).map((ids) => ['Mailbox/get', { accountId: target, ids, properties: ['id', 'role'] }] as const),
    ];
    const places = new Map<string, Record<string, boolean> | null>();
    const roles = new Map<string, string | null>();
    for (const part of batched(calls, this.c.api.getMaxCallsInRequest())) {
      const response = await this.c.api.requestNetworkOnly(part.map(([method, args], index) => call(method, args, String(index))));
      part.forEach(([method], index) => {
        const { list, notFound } = requireResult(response, method, 'Failed to read the message\'s folders', index);
        for (const { id, mailboxIds, role } of (list ?? []) as Array<{ id: string; mailboxIds?: Record<string, boolean>; role?: string | null }>) {
          if (method === 'Mailbox/get') roles.set(id, role ?? null);
          else if (mailboxIds) places.set(id, mailboxIds);
        }
        for (const id of (notFound ?? []) as string[]) (method === 'Mailbox/get' ? roles : places).set(id, null);
      });
    }
    if (!emailIds.every((id) => places.has(id)) || !folders.every((id) => roles.has(id))) throw new Error('The answer does not say where the messages are');
    return emailIds.map((id) => {
      const mailboxIds = places.get(id);
      if (!mailboxIds) return null;
      const place = Object.fromEntries(Object.keys(mailboxIds).filter((folder) => mailboxIds[folder]).map((folder) => [folder, roles.get(folder) ?? null]));
      return target === this.c.accountId ? place : scopedKeys(place, target);
    });
  }
  /** getEmailPlaces for one message. */
  async getEmailPlace(emailId: string, folderIds: string[], accountId?: string): Promise<EmailPlace | null> {
    return (await this.getEmailPlaces([emailId], folderIds, accountId))[0];
  }
  async queryEmailFields(
    filter: Record<string, unknown>,
    properties: string[],
    accountId?: string,
    limit: number = 10000,
    opts?: { transfer?: boolean },
  ): Promise<Array<Record<string, unknown>>> {
    const targetAccountId = accountId || this.c.accountId;
    const pageSize = Math.min(500, this.c.api.getMaxObjectsInGet());
    const seen = new Set<string>();
    const list: Array<Record<string, unknown>> = [];
    let position = 0;
    while (list.length < limit) {
      const requested = Math.min(pageSize, limit - list.length);
      const response = await sendBatch(this.c.transport, [
        call("Email/query", {
          accountId: targetAccountId,
          filter,
          sort: [{ property: "receivedAt", isAscending: false }],
          position,
          limit: requested,
          calculateTotal: true,
        }),
        call("Email/get", {
          accountId: targetAccountId,
          "#ids": { resultOf: "0", name: "Email/query", path: "/ids" },
          properties: ["id", ...properties],
        }, "1"),
      ], undefined, opts?.transfer ? { transfer: true } : undefined);
      assertQuerySucceeded(response, 'Email query');
      const [getName, getResult] = answerAt(response, 1) ?? [];
      if (getName !== "Email/get" || !getResult) {
        throw new Error(methodErrorMessage(response, 'Failed to get emails'));
      }
      const { ids = [], total } = (answerAt(response)?.[1] ?? {}) as { ids?: string[]; total?: number };
      for (const email of (getResult.list || []) as Array<Record<string, unknown>>) {
        const id = email.id as string;
        if (seen.has(id)) continue;
        seen.add(id);
        list.push(email);
      }
      position += ids.length;
      // A server may answer with fewer ids than asked for: a short page ends
      // the list only when no total says more is left.
      if (ids.length === 0 || (typeof total === 'number' ? position >= total : ids.length < requested)) break;
    }
    return list;
  }
  /**
   * Messages, drafts left out, whose In-Reply-To or References header holds
   * `messageId`: the candidates for the user's reply to or forward of it
   * (lib/own-responses.ts). Only the properties findOwnResponseDates reads.
   * A header condition matches text in the header (RFC 8621 4.4.1), so
   * findOwnResponseDates checks the parsed ids again.
   */
  async queryResponsesTo(messageId: string, accountId?: string): Promise<Email[]> {
    const targetAccountId = accountId || this.c.accountId;
    const response = await sendBatch(this.c.transport, [
      call("Email/query", {
        accountId: targetAccountId,
        filter: {
          operator: "AND",
          conditions: [
            { operator: "OR", conditions: [{ header: ["In-Reply-To", messageId] }, { header: ["References", messageId] }] },
            { notKeyword: "$draft" },
          ],
        },
        sort: [{ property: "receivedAt", isAscending: false }],
        limit: RESPONSE_CANDIDATES_LIMIT,
      }),
      call("Email/get", {
        accountId: targetAccountId,
        "#ids": { resultOf: "0", name: "Email/query", path: "/ids" },
        properties: ["id", "from", "sentAt", "receivedAt", "subject", "inReplyTo", "references", "keywords"],
      }, "1"),
    ]);
    const [name, result] = answerAt(response, 1) ?? [];
    if (name !== "Email/get" || !result) throw new Error(methodErrorMessage(response, `Email/query for the responses to ${messageId} failed`));
    return (result.list ?? []) as Email[];
  }
  /**
   * Lightweight Sent-folder read for compose recipient autocomplete: fetches
   * only `id`, `to`, `cc`, and `receivedAt`, without `Thread/get` or draft
   * thread lookups so opening compose/search costs one small round trip.
   */
  async getSentRecipients(mailboxId: string, accountId?: string, limit: number = 300): Promise<Email[]> {
    const targetAccountId = accountId || this.c.accountId;
    const response = await sendBatch(this.c.transport, [
      call("Email/query", {
        accountId: targetAccountId,
        filter: { inMailbox: mailboxId },
        sort: [{ property: "receivedAt", isAscending: false }],
        limit,
        position: 0,
      }),
      call("Email/get", {
        accountId: targetAccountId,
        "#ids": { resultOf: "0", name: "Email/query", path: "/ids" },
        properties: ["id", "to", "cc", "receivedAt"],
      }, "1"),
    ], undefined, { background: true });
    const getResponse = resultOf(answerAt(response, 1), "Email/get");
    if (!getResponse) throw new Error(methodErrorMessage(response, 'Failed to get sent recipients'));
    return (getResponse.list || []) as Email[];
  }
  async searchSentRecipients(query: string, sentMailboxId: string, accountId?: string, limit: number = 60): Promise<Array<{ name: string; email: string }>> {
    const q = query.trim();
    if (!q || !sentMailboxId) return [];
    try {
      const targetAccountId = accountId || this.c.accountId;
      const response = await sendBatch(this.c.transport, [
        call("Email/query", {
          accountId: targetAccountId,
          filter: {
            operator: "AND",
            conditions: [
              { inMailbox: sentMailboxId },
              { operator: "OR", conditions: [{ to: q }, { cc: q }] },
            ],
          },
          sort: [{ property: "receivedAt", isAscending: false }],
          limit,
        }),
        // Fetch ONLY the recipient fields - no subject/preview/body/attachments.
        call("Email/get", {
          accountId: targetAccountId,
          "#ids": { resultOf: "0", name: "Email/query", path: "/ids" },
          properties: ["to", "cc"],
        }, "1"),
      ]);
      const emails = (answerAt(response, 1)?.[1]?.list || []) as Email[];
      const lower = q.toLowerCase();
      const byEmail = new Map<string, { name: string; email: string }>();
      for (const email of emails) {
        for (const r of [...(email.to || []), ...(email.cc || [])]) {
          if (!r.email) continue;
          const key = r.email.toLowerCase().trim();
          // `.invalid` stands in for an address an import didn't have (lib/mail-import/pst/extract.ts).
          if (!key || key.endsWith(".invalid") || byEmail.has(key)) continue;
          // The query matched *some* recipient of the message; keep only the
          // addresses that actually match, not every co-recipient.
          if (key.includes(lower) || (r.name && r.name.toLowerCase().includes(lower))) {
            byEmail.set(key, { name: (r.name || "").trim(), email: r.email });
          }
        }
      }
      return Array.from(byEmail.values());
    } catch (error) {
      console.error('Recipient search failed:', error);
      return [];
    }
  }
  async getThread(threadId: string, accountId?: string): Promise<Thread | null> {
    try {
      const [thread] = await mail.getThreads(this.c.transport, accountId || this.c.accountId, [threadId], { onError: 'skip' });
      return thread || null;
    } catch (error) {
      console.error('Failed to get thread:', error);
      return null;
    }
  }
  async getThreads(threadIds: string[], accountId?: string): Promise<Thread[]> {
    if (threadIds.length === 0) return [];
    try {
      return await mail.getThreads(this.c.transport, accountId || this.c.accountId, threadIds, { onError: 'skip' });
    } catch (error) {
      console.error('Failed to get threads:', error);
      return [];
    }
  }
  /** The messages of a conversation, newest first. Throws when they can't be read: empty means there are none. */
  async getThreadEmails(threadId: string, accountId?: string, options?: { newest?: number }): Promise<Email[]> {
    const targetAccountId = accountId || this.c.accountId;
    const emailArgs = {
      accountId: targetAccountId,
      properties: [
        ...EMAIL_LIST_PROPERTIES,
        "textBody", "htmlBody", "bodyValues",
        "attachments", "blobId", "sentAt", "bcc", "replyTo",
        "messageId", "inReplyTo", "references", "headers", "bodyStructure",
      ],
      fetchTextBodyValues: true,
      fetchHTMLBodyValues: true,
      fetchAllBodyValues: true,
      maxBodyValueBytes: 256000,
    };
    let emails: Email[] | null = null;
    let thread: Thread | null = null;

    if (options?.newest === undefined) {
      const response = await sendBatch(this.c.transport, [
        call("Thread/get", { accountId: targetAccountId, ids: [threadId] }, "0"),
        call("Email/get", {
          ...emailArgs,
          "#ids": { resultOf: "0", name: "Thread/get", path: "/list/*/emailIds" },
        }, "1"),
      ]);
      const threads = requireResult(response, "Thread/get", "Failed to get thread emails");
      thread = (threads as { list?: Thread[] }).list?.[0] ?? null;
      if (!thread?.emailIds?.length) {
        return [];
      }
      const [eMethod, eResult] = answerAt(response, 1) ?? [];
      if (eMethod === "Email/get") {
        emails = applyListAuthenticationResults(((eResult as { list?: Email[] })?.list) || []);
      }
    } else {
      thread = (await mail.getThreads(this.c.transport, targetAccountId, [threadId], { onError: 'throw', message: "Failed to get thread emails" }))[0] ?? null;
      if (!thread?.emailIds?.length) {
        return [];
      }
    }

    if (emails === null) {
      // Thread/get lists a thread's messages oldest first (RFC 8621 3.1).
      const ids = options?.newest !== undefined && options.newest > 0 ? thread.emailIds.slice(-options.newest) : thread.emailIds;
      emails = [];
      for (const batchIds of batched(ids, this.c.api.getMaxObjectsInGet())) {
        const emailResult = await mail.getEmailObjects<Email>(this.c.transport, targetAccountId, batchIds, emailArgs, { onError: "throw", message: "Failed to get thread emails" });
        emails.push(...applyListAuthenticationResults(emailResult.list || []));
      }
    }

    if (emails.length > 0) {
      // One batched refetch for the whole thread rather than per-message,
      // to avoid an N+1 request pattern on threads with several oversized
      // messages (#884).
      await this.refetchTruncatedBodyValues(emails, targetAccountId);
      for (const email of emails) addBodyMediaToAttachments(email);

      if (accountId && accountId !== this.c.accountId) {
        namespaceMailboxIds(emails, accountId);
      }

      return emails.sort((a: Email, b: Email) =>
        new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime()
      );
    }

    return [];
  }
  /**
   * Whether a sender or subject sorted list of the account keeps the order
   * the server returned. Stalwart collates those itself (lowercased
   * byte-order keys, empty values last), which the client comparator would
   * only disturb; every Stalwart account lists principals:owner in its
   * accountCapabilities. Another server's pages are re-sorted
   * case-insensitively.
   */
  keepsServerTextOrder(accountId?: string): boolean {
    return this.c.api.hasAccountCapability("urn:ietf:params:jmap:principals:owner", accountId);
  }
}
