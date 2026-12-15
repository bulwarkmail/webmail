/**
 * Archived items in the Bulwark layer: Stalwart's store of deleted mail
 * (urn:stalwart:jmap), listed and restored.
 */
import { sendBatch, call } from "./core/batch";
import { batched } from "./core/request-limits";
import { jmapError, type JmapErrorInfo } from "./core/errors";
import { ARCHIVED_ITEM_USING, STALWART_CAPABILITY, buildRestoreCalls, hasArchivedEmail, listArchivedEmailsPaged, readRestoreResults, type ArchiveIo, type ArchiveListResult, type ArchiveQueryPage, type RestoreResult } from "@/lib/recovery/archived-items";
import type { ClientHost } from "./client-host";
import type { JmapResponse } from "./core/protocol";
import { answerAt } from "./core/calls";
import { errorMessage } from "@/lib/error-message";

export class ArchivedItemSteps {
  constructor(private readonly c: ClientHost) {}

  // ── Recover deleted items (Stalwart Enterprise, lib/recovery/archived-items.ts) ──

  advertisesArchivedItems(accountId?: string): boolean {
    return this.c.api.hasAccountCapability(STALWART_CAPABILITY, accountId || this.c.accountId);
  }
  /** Accounts whose server refused the `accountId` filter (every user without Impersonate). */
  private archiveFilterRefused = new Set<string>();
  /**
   * One page of the account's archived item ids, newest first. A request of
   * its own: without an Enterprise license Stalwart refuses it (`forbidden`),
   * and that must not take other calls down with it. The `accountId` filter
   * keeps an admin's answer to this account; a normal user is refused it
   * (`unsupportedFilter`) and asked again without it, once per account.
   */
  async queryArchivedItemIds(accountId?: string, options: { position?: number; limit?: number; calculateTotal?: boolean } = {}): Promise<ArchiveQueryPage> {
    const id = accountId || this.c.accountId;
    const args: Record<string, unknown> = { accountId: id };
    if (options.position) args.position = options.position;
    if (options.limit) args.limit = options.limit;
    if (options.calculateTotal) args.calculateTotal = true;
    const ask = async (filtered: boolean) => {
      const response = await sendBatch(this.c.transport, [call("x:ArchivedItem/query", filtered ? { ...args, filter: { accountId: id } } : args, "q")], ARCHIVED_ITEM_USING);
      return answerAt(response) ?? [];
    };
    let [method, result] = await ask(!this.archiveFilterRefused.has(id));
    if (method === "error" && (result as JmapErrorInfo | undefined)?.type === "unsupportedFilter" && !this.archiveFilterRefused.has(id)) {
      this.archiveFilterRefused.add(id);
      [method, result] = await ask(false);
    }
    if (method !== "x:ArchivedItem/query") {
      const error = result as JmapErrorInfo | undefined;
      throw jmapError(error?.description || "Failed to list deleted items", error);
    }
    const { ids, total } = result as { ids?: unknown; total?: unknown };
    return {
      ids: Array.isArray(ids) ? ids.filter((v): v is string => typeof v === "string") : [],
      total: typeof total === "number" ? total : null,
    };
  }
  #archiveIo(accountId: string): ArchiveIo {
    return {
      query: (position, limit) => this.queryArchivedItemIds(accountId, { position, limit, calculateTotal: true }),
      get: async (ids) => {
        const calls = batched(ids, this.c.api.getMaxObjectsInGet())
          .map((batch, i) => call("x:ArchivedItem/get", { accountId, ids: batch }, `g${i}`));
        const list: unknown[] = [];
        for (const group of batched(calls, this.c.api.getMaxCallsInRequest())) {
          const response = await sendBatch(this.c.transport, group, ARCHIVED_ITEM_USING);
          for (const [method, result] of response.methodResponses ?? []) {
            if (method !== "x:ArchivedItem/get") {
              const error = result as JmapErrorInfo | undefined;
              throw jmapError(error?.description || "Failed to read deleted items", error);
            }
            const items = (result as { list?: unknown }).list;
            if (Array.isArray(items)) list.push(...items);
          }
        }
        return list;
      },
    };
  }
  /** The account's deleted messages inside the days window, newest first, in pages (see listArchivedEmailsPaged). */
  async listArchivedEmails(accountId?: string, options: { days?: number; startPosition?: number } = {}): Promise<ArchiveListResult> {
    const id = accountId || this.c.accountId;
    return listArchivedEmailsPaged(this.#archiveIo(id), id, { days: options.days ?? 0, startPosition: options.startPosition });
  }
  /** Whether at least one deleted message of the account is inside the days window. */
  async hasArchivedEmail(accountId?: string, options: { days?: number } = {}): Promise<boolean> {
    const id = accountId || this.c.accountId;
    return hasArchivedEmail(this.#archiveIo(id), id, { days: options.days ?? 0 });
  }
  async restoreArchivedItems(ids: string[], accountId?: string): Promise<RestoreResult[]> {
    const id = accountId || this.c.accountId;
    const calls = buildRestoreCalls(ids, id, this.c.api.getMaxObjectsInSet())
      .map(([method, args, callId]) => {
        if (method !== 'x:ArchivedItem/set') throw new Error('Unexpected restore method');
        return call(method, args, callId);
      });
    const results: RestoreResult[] = [];
    for (const group of batched(calls, this.c.api.getMaxCallsInRequest())) {
      try {
        const response: JmapResponse = await sendBatch(this.c.transport, group, ARCHIVED_ITEM_USING);
        results.push(...readRestoreResults(group, (response.methodResponses ?? [])));
      } catch (error) {
        const reason = errorMessage(error);
        for (const [, args] of group) {
          results.push(...Object.keys(args.update as Record<string, unknown>).map((itemId) => ({ id: itemId, ok: false, error: reason })));
        }
      }
    }
    return results;
  }
}
