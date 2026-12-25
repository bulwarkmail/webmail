/**
 * Mailboxes in the Bulwark layer: the folder tree across the own and shared
 * accounts, team folders hidden from it, folder writes, and the changes of
 * a collection since a state.
 */
import { call, sendBatch, type Call } from "./core/batch";
import type { Mailbox, CollectionChanges } from "./types";
import { DEFAULT_MAILBOX_RIGHTS } from "./types";
import { batched, itemsPerRequest } from "./core/request-limits";
import { debug } from "@/lib/debug";
import { jmapError } from "./core/errors";
import type { ClientHost } from "./client-host";
import * as mail from "./core/mail";
import { scopedId } from "./scoped-ids";
import { type JmapResponse, MAIL_CAPABILITY, usingCapabilities } from "./core/protocol";
import { QUOTA_CAPABILITY, type JmapQuota } from "./core/quota";
import { toStorageQuota, type StorageQuota } from "@/lib/quota";
import { answerAt, answerFor, resultOf } from "./core/calls";
import { stalwartChangeId } from "./stalwart-state";
import { getOfflineHooks } from "./offline-hooks";
import { HiddenFolderRegistry, splitHiddenFolders } from "@/lib/team-mailboxes/hidden-folders";
import { mailboxListCapped } from "./mailbox-wire";
import { isAccountAccessDenial } from "./partial-accounts";

export class MailboxSteps {
  constructor(private readonly c: ClientHost) {}

  /**
   * Mailbox/get without ids can silently stop at maxObjectsInGet, leaving
   * children without their parents. Querying all ids keeps the tree complete.
   */
  async #fetchMailboxTree(accountId: string): Promise<JmapResponse> {
    const tree = await mail.getMailboxTree(this.c.transport, accountId, { skipOfflineRecord: true });
    return { methodResponses: [["Mailbox/get", { list: tree.list, state: tree.state }, "0"]] };
  }
  /**
   * Raw ids of the team notes folders left out of the folder lists, per JMAP
   * account (lib/team-mailboxes/hidden-folders.ts). Queries without a folder
   * exclude them.
   */
  hiddenFolders = new HiddenFolderRegistry();
  hiddenMailboxIds(accountId?: string): string[] {
    return this.hiddenFolders.ids(accountId || this.c.accountId);
  }
  async getMailboxes(accountId?: string, options?: { includeHidden?: boolean }): Promise<Mailbox[]> {
    const acctId = accountId || this.c.accountId;
    try {
      const calls: Call[] = [
        call("Mailbox/get", { accountId: acctId, properties: mail.MAILBOX_PROPERTIES }),
      ];
      let response: JmapResponse = await sendBatch(this.c.transport, calls, undefined, { skipOfflineRecord: true });
      if (mailboxListCapped(answerAt(response))) {
        response = await this.#fetchMailboxTree(acctId);
      }
      getOfflineHooks()?.record(this.c.api, calls, response);

      const mailboxResult = resultOf(answerAt(response), "Mailbox/get");
      if (mailboxResult) {
        const allMailboxes = (mailboxResult.list || []) as mail.JmapMailbox[];
        const { visible, hiddenIds } = splitHiddenFolders(allMailboxes, acctId === this.c.accountId);
        this.hiddenFolders.setAll(acctId, hiddenIds);
        const rawMailboxes = options?.includeHidden ? allMailboxes : visible;

        debug.log('jmap', `[JMAP Mailbox] getMailboxes returned ${rawMailboxes.length} mailboxes for account ${acctId}`);

        return rawMailboxes.map((mb) => ({
          id: mb.id,
          originalId: undefined,
          name: mb.name,
          parentId: mb.parentId || undefined,
          role: mb.role || undefined,
          sortOrder: mb.sortOrder ?? 0,
          totalEmails: mb.totalEmails ?? 0,
          unreadEmails: mb.unreadEmails ?? 0,
          totalThreads: mb.totalThreads ?? 0,
          unreadThreads: mb.unreadThreads ?? 0,
          myRights: mb.myRights || DEFAULT_MAILBOX_RIGHTS,
          isSubscribed: mb.isSubscribed ?? true,
          accountId: acctId,
          accountName: this.c.accounts[acctId]?.name || this.c.username,
          isShared: acctId !== this.c.accountId,
        }) as Mailbox);
      }

      throw new Error('Unexpected response format');
    } catch (error) {
      // Never substitute a placeholder here. A refused request (the server's
      // maxConcurrentRequests ceiling during a push-driven refresh burst) used
      // to yield a lone synthetic "Inbox" with a made-up id, and the store then
      // replaced the real folder tree with it: the sidebar showed only Inbox
      // (empty, since the id matched nothing) until a reload (#780). Callers
      // keep what they already have, or surface the failure.
      console.error('Failed to get mailboxes:', error);
      throw error instanceof Error ? error : new Error('Failed to get mailboxes');
    }
  }
  async getAllMailboxes(options?: { onFailedAccounts?: (accountIds: string[]) => void }): Promise<Mailbox[]> {
    const { mailboxes, failedAccountIds } = await this.getAllMailboxesWithState();
    if (failedAccountIds) options?.onFailedAccounts?.(failedAccountIds);
    return mailboxes;
  }
  /**
   * Like getAllMailboxes, but also returns the Mailbox collection `state`
   * (RFC 8620 §5.1) of every account fetched, keyed by accountId. The store
   * remembers those states so a later push can be resolved with
   * Mailbox/changes (delta) instead of re-fetching every folder tree.
   *
   * `failedAccountIds` names the shared accounts that couldn't answer: their
   * folders are missing from the list, not gone. A shared account that refuses
   * access has no folders here. Throws when the own account fails.
   */
  async getAllMailboxesWithState(
    options?: { includeQuota?: boolean },
  ): Promise<{ mailboxes: Mailbox[]; states: Record<string, string>; quota?: StorageQuota | null; failedAccountIds?: string[] }> {
    try {
      const allMailboxes: Mailbox[] = [];
      const states: Record<string, string> = {};
      const accountIds = Object.keys(this.c.accounts);

      if (accountIds.length === 0) {
        return { mailboxes: await this.getMailboxes(), states };
      }

      const failed = new Set<string>();
      let quotaResult: StorageQuota | null | undefined;
      const carryQuota = Boolean(options?.includeQuota && this.c.api.supportsQuota() && !this.c.offlineOnly);

      // One Mailbox/get per account, packed maxCallsInRequest to a request and
      // a few requests in flight at once. One request per account, one after
      // the other, made the folder tree wait N round trips: ~14 s for 300
      // shared accounts behind a proxy (#1409). Half of maxConcurrentRequests
      // leaves room for the message list and push requests that run at login.
      const maxCalls = this.c.api.getMaxCallsInRequest();
      const batches = batched(accountIds, itemsPerRequest(maxCalls, 1));
      const perAccount: Mailbox[][] = accountIds.map(() => []);

      const fetchBatch = async (batch: string[], offset: number) => {
        const calls: Call[] = batch.map((accountId, i): Call => call("Mailbox/get",
          { accountId, properties: mail.MAILBOX_PROPERTIES }, String(i)));
        const withQuotaHere = carryQuota && offset === 0 && calls.length < maxCalls;
        if (withQuotaHere) {
          calls.push(call("Quota/get", { accountId: this.c.accountId }, "q"));
        }
        try {
          const response = await sendBatch(
            this.c.transport,
            calls,
            withQuotaHere ? usingCapabilities(QUOTA_CAPABILITY, MAIL_CAPABILITY) : undefined,
            { skipOfflineRecord: true },
          );
          if (withQuotaHere) {
            const qMatch = answerFor(response, "q");
            if (qMatch?.[0] === "Quota/get") {
              getOfflineHooks()?.record(this.c.api,
                [call("Quota/get", { accountId: this.c.accountId })],
                { methodResponses: [["Quota/get", qMatch[1], "0"]] },
              );
              quotaResult = toStorageQuota((qMatch[1]?.list || []) as JmapQuota[]);
            }
          }

          for (const [i, accountId] of batch.entries()) {
            let match = answerFor(response, String(i));
            // Keep the packed fast path for small accounts. One too large for
            // it is reloaded through query/get pages.
            if (mailboxListCapped(match)) {
              try {
                const complete = await this.#fetchMailboxTree(accountId);
                match = answerAt(complete);
              } catch (error) {
                failed.add(accountId);
                console.error(`Failed to fetch all mailboxes for account ${accountId}:`, error);
                continue;
              }
            }
            if (match?.[0] !== "Mailbox/get") {
              debug.warn('jmap', `[JMAP Mailbox] getAllMailboxes: account ${accountId} answered ${match?.[0] ?? 'nothing'}`, match?.[1]);
              if (!isAccountAccessDenial((match?.[1] as { type?: string } | undefined)?.type)) failed.add(accountId);
              continue;
            }
            getOfflineHooks()?.record(this.c.api,
              [call("Mailbox/get", { accountId, properties: mail.MAILBOX_PROPERTIES })],
              { methodResponses: [["Mailbox/get", match[1], "0"]] },
            );
            const { visible: rawMailboxes, hiddenIds } = splitHiddenFolders(
              (match[1].list || []) as mail.JmapMailbox[], accountId === this.c.accountId,
            );
            this.hiddenFolders.setAll(accountId, hiddenIds);
            const mailboxState = (match[1] as { state?: unknown }).state;
            if (typeof mailboxState === 'string') {
              states[accountId] = mailboxState;
            }

            debug.log('jmap', `[JMAP Mailbox] getAllMailboxes: account ${accountId} returned ${rawMailboxes.length} mailboxes (isPrimary: ${accountId === this.c.accountId})`);

            perAccount[offset + i] = rawMailboxes.map((mb) => this.#mapRawMailbox(mb, accountId));
          }
        } catch (error) {
          for (const accountId of batch) failed.add(accountId);
          console.error(`Failed to fetch mailboxes for accounts ${batch.join(', ')}:`, error);
        }
      };

      let next = 0;
      const workers = Array.from(
        { length: Math.min(batches.length, Math.max(1, Math.floor(this.c.api.getMaxConcurrentRequests() / 2))) },
        async () => {
          while (next < batches.length) {
            const index = next++;
            await fetchBatch(batches[index], index * batches[0].length);
          }
        },
      );
      await Promise.all(workers);

      // Without the own account's folders there is no list worth showing: the
      // caller keeps the one it has.
      if (failed.has(this.c.accountId)) throw new Error('Failed to load the complete mailbox list');

      // Accounts keep the session's order, whichever batch answered first.
      for (const mailboxes of perAccount) allMailboxes.push(...mailboxes);

      // Nothing from the accounts that answered is not "no folders at all".
      if (allMailboxes.length === 0 && failed.size > 0) {
        throw new Error('Failed to fetch mailboxes for all accounts');
      }

      return {
        mailboxes: allMailboxes,
        states,
        ...(quotaResult !== undefined ? { quota: quotaResult } : {}),
        ...(failed.size > 0 ? { failedAccountIds: [...failed] } : {}),
      };
    } catch (error) {
      // No placeholder fallback (see getMailboxes): the caller keeps its
      // current list rather than showing a folder tree the server never sent.
      console.error("Failed to fetch all mailboxes:", error);
      throw error instanceof Error ? error : new Error('Failed to fetch mailboxes');
    }
  }
  /**
   * Maps a raw JMAP Mailbox into the store's shape. Folders of a delegated
   * (non-primary) account get namespaced ids (`accountId:id`) exactly like
   * getAllMailboxes produces them, so a delta-patched folder matches the row
   * it replaces.
   */
  #mapRawMailbox(mb: mail.JmapMailbox, accountId: string): Mailbox {
    const isPrimary = accountId === this.c.accountId;
    const account = this.c.accounts[accountId];
    return {
      id: isPrimary ? mb.id : scopedId(accountId, mb.id),
      originalId: mb.id,
      name: mb.name,
      parentId: mb.parentId ? (isPrimary ? mb.parentId : scopedId(accountId, mb.parentId)) : undefined,
      role: mb.role || undefined,
      sortOrder: mb.sortOrder ?? 0,
      totalEmails: mb.totalEmails ?? 0,
      unreadEmails: mb.unreadEmails ?? 0,
      totalThreads: mb.totalThreads ?? 0,
      unreadThreads: mb.unreadThreads ?? 0,
      myRights: mb.myRights || DEFAULT_MAILBOX_RIGHTS,
      isSubscribed: mb.isSubscribed ?? true,
      accountId,
      accountName: account?.name || (isPrimary ? this.c.username : accountId),
      isShared: !isPrimary,
    } as Mailbox;
  }
  /**
   * Fetches only the given mailboxes (Mailbox/get with `ids`), mapped like
   * getAllMailboxes. Used to patch the folders a Mailbox/changes response
   * reported as updated without re-fetching the whole tree.
   */
  async getMailboxesByIds(ids: string[], accountId?: string): Promise<Mailbox[]> {
    const acctId = accountId || this.c.accountId;
    if (ids.length === 0) return [];
    const mailboxes: Mailbox[] = [];
    for (const batchIds of batched(ids, this.c.api.getMaxObjectsInGet())) {
      const mailboxResult = await mail.getMailboxes(this.c.transport, acctId, batchIds, { onError: 'throw', message: 'Unexpected response format' });
      const { visible, hiddenIds } = splitHiddenFolders(
        (mailboxResult.list || []) as mail.JmapMailbox[], acctId === this.c.accountId,
      );
      this.hiddenFolders.add(acctId, hiddenIds);
      mailboxes.push(...visible.map((mb) => this.#mapRawMailbox(mb, acctId)));
    }
    return mailboxes;
  }
  /**
   * Generic `Foo/changes` (RFC 8620 §5.2). Returns null when the server can
   * no longer compute a delta from `sinceState` (`cannotCalculateChanges`,
   * a too-old state, a state that went backwards, or any other error) - the
   * caller then falls back to a full re-fetch. `hasMoreChanges` is surfaced
   * rather than paged through: a delta that large is cheaper to resolve with
   * a fresh query.
   */
  async #getCollectionChanges(type: 'Email' | 'Mailbox', sinceState: string, accountId?: string, maxChanges?: number): Promise<CollectionChanges | null> {
    const targetAccountId = accountId || this.c.accountId;
    try {
      const result = await mail.getChanges(this.c.transport, type, targetAccountId, sinceState, maxChanges, { onError: 'empty', empty: null });
      if (!result) return null;
      const r = result as {
        oldState?: string;
        newState?: string;
        hasMoreChanges?: boolean;
        created?: string[];
        updated?: string[];
        destroyed?: string[];
        updatedProperties?: string[] | null;
      };
      if (typeof r.newState !== 'string') return null;
      // Stalwart's change ids only grow. A newState below sinceState means its
      // counters went back - a restore, or an upgrade that kept the old change
      // log but restarted the counters lower (1.0 counts per collection where
      // 0.16 counted per account) - and it then answers an old state with an
      // empty delta, skipping every change since. Take the full fetch instead.
      // A multi-node 1.0 cluster can trip this harmlessly: a node answers from
      // its cache for up to 5 seconds, so it may be behind a state another
      // node already handed out. That costs one extra full fetch.
      if (this.c.api.hasAccountCapability('urn:stalwart:jmap', targetAccountId)) {
        const since = stalwartChangeId(sinceState);
        const next = stalwartChangeId(r.newState);
        if (since !== null && next !== null && next < since) {
          debug.warn('jmap', `[JMAP] ${type}/changes went back from ${sinceState} to ${r.newState}, falling back to a full fetch`);
          return null;
        }
      }
      return {
        oldState: r.oldState ?? sinceState,
        newState: r.newState,
        hasMoreChanges: r.hasMoreChanges === true,
        created: r.created ?? [],
        updated: r.updated ?? [],
        destroyed: r.destroyed ?? [],
        updatedProperties: Array.isArray(r.updatedProperties) ? r.updatedProperties : null,
      };
    } catch (error) {
      debug.log('jmap', `[JMAP] ${type}/changes since ${sinceState} unavailable, falling back to a full fetch`, error);
      return null;
    }
  }
  /** Email/changes since `sinceState` for the account (see getCollectionChanges). */
  getEmailChanges(sinceState: string, accountId?: string, maxChanges?: number): Promise<CollectionChanges | null> {
    return this.#getCollectionChanges('Email', sinceState, accountId, maxChanges);
  }
  /** Mailbox/changes since `sinceState` for the account (see getCollectionChanges). */
  getMailboxChanges(sinceState: string, accountId?: string, maxChanges?: number): Promise<CollectionChanges | null> {
    return this.#getCollectionChanges('Mailbox', sinceState, accountId, maxChanges);
  }
  async createMailbox(name: string, parentId?: string, accountId?: string, options?: { role?: string }): Promise<Mailbox> {
    const targetAccountId = accountId || this.c.accountId;
    const createId = `new-${Date.now()}`;
    // Subscribe explicitly: IMAP clients that list folders via LSUB
    // (Thunderbird) hide unsubscribed mailboxes, and the server default is
    // not guaranteed to be true. (#951)
    const createData: Record<string, unknown> = { name, isSubscribed: true };
    if (parentId) {
      createData.parentId = parentId;
    }
    if (options?.role) {
      createData.role = options.role;
    }

    const result = await mail.setMailboxes(this.c.transport, targetAccountId, {
      create: { [createId]: createData },
    }, { onError: 'fail', what: 'Create mailbox' });
    if (result?.notCreated?.[createId]) {
      const err = result.notCreated[createId];
      throw jmapError(err.description || `Failed to create mailbox: ${err.type || 'unknown error'}`, err);
    }

    const created = result?.created?.[createId];
    if (!created?.id) {
      throw new Error('Failed to create mailbox: no ID returned');
    }

    return {
      id: created.id,
      name,
      parentId,
      role: options?.role,
      sortOrder: 0,
      totalEmails: 0,
      unreadEmails: 0,
      totalThreads: 0,
      unreadThreads: 0,
      myRights: DEFAULT_MAILBOX_RIGHTS,
      isSubscribed: true,
      accountId: targetAccountId,
      accountName: this.c.accounts[targetAccountId]?.name || (targetAccountId === this.c.accountId ? this.c.username : targetAccountId),
      isShared: targetAccountId !== this.c.accountId,
    };
  }
  async updateMailbox(mailboxId: string, changes: { name?: string; parentId?: string | null; role?: string | null; sortOrder?: number; isSubscribed?: boolean }, accountId?: string): Promise<void> {
    const targetAccountId = accountId || this.c.accountId;
    const result = await mail.setMailboxes(this.c.transport, targetAccountId, {
      update: { [mailboxId]: changes },
    }, { onError: 'fail', what: 'Update mailbox' });
    if (result?.notUpdated?.[mailboxId]) {
      const err = result.notUpdated[mailboxId];
      throw jmapError(err.description || `Failed to update mailbox: ${err.type || 'unknown error'}`, err);
    }
  }
  async updateMailboxes(
    updates: Record<string, { name?: string; parentId?: string | null; role?: string | null; sortOrder?: number }>,
    accountId?: string,
  ): Promise<Record<string, string>> {
    const targetAccountId = accountId || this.c.accountId;
    const failed: Record<string, string> = {};
    for (const batch of batched(Object.entries(updates), this.c.api.getMaxObjectsInSet())) {
      const result = await mail.setMailboxes(this.c.transport, targetAccountId, { update: Object.fromEntries(batch) }, {
        onError: 'throw', message: 'Failed to update mailboxes', serverReason: true, ifUnanswered: null,
      });
      const notUpdated = (result?.notUpdated ?? {}) as Record<string, { type?: string }>;
      for (const [id, err] of Object.entries(notUpdated)) {
        failed[id] = err?.type || 'unknown';
      }
    }
    return failed;
  }
  /**
   * Destroys a folder. By default the server refuses a non-empty folder
   * (`mailboxHasEmail`); with `removeEmails` the messages that are only in
   * this folder go with it (`onDestroyRemoveEmails`, RFC 8621 §2.5).
   */
  async deleteMailbox(mailboxId: string, accountId?: string, options?: { removeEmails?: boolean }): Promise<void> {
    const targetAccountId = accountId || this.c.accountId;
    const result = await mail.setMailboxes(this.c.transport, targetAccountId, {
      destroy: [mailboxId],
      ...(options?.removeEmails ? { onDestroyRemoveEmails: true } : {}),
    }, { onError: 'fail', what: 'Delete mailbox' });
    if (result?.notDestroyed?.[mailboxId]) {
      const err = result.notDestroyed[mailboxId];
      throw jmapError(err.description || `Failed to delete mailbox: ${err.type || 'unknown error'}`, err);
    }
  }
}
