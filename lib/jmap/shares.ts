/**
 * Sharing in the Bulwark layer: share notifications, who a mailbox,
 * calendar or address book is shared with, the share targets the sharing
 * dialog lists, and applying a batch of share changes across types.
 */
import { invoke, sendBatch, call, type Call, type SetMethod } from "./core/batch";
import { confirmDismissal } from "./core";
import type { MailboxRights, ShareNotification, AddressBookRights, CalendarRights } from "./types";
import { batched } from "./core/request-limits";
import { jmapError, type JmapErrorInfo } from "./core/errors";
import { buildShareSetCalls, failAll, parseShareTargets, readShareSetResults, SET_METHOD, type ShareChange, type ShareChangeResult, type ShareTarget } from "./share-batch";
import type { ShareKind } from "./share-rights";
import type { ClientHost } from "./client-host";
import * as contacts from "./core/contacts";
import { MAIL_SHARE_CAPABILITY, MAIL_CAPABILITY, PRINCIPALS_CAPABILITY, usingCapabilities } from "./core/protocol";
import { answerAt, methodErrorOf } from "./core/calls";

export class ShareSteps {
  constructor(private readonly c: ClientHost) {}

  // ── ShareNotification (RFC 9670 §3) ────────────────────────────

  /** Whether the server can report who shared what with this user. */
  supportsShareNotifications(): boolean {
    return this.c.api.supportsPrincipals();
  }
  /**
   * Every pending share notification of the user's own account, oldest
   * first. The list is small by construction: notifications are destroyed
   * once they have been shown (see destroyShareNotifications).
   */
  async getShareNotifications(): Promise<ShareNotification[]> {
    if (!this.supportsShareNotifications()) return [];
    const accountId = this.c.accountId;
    const response = await sendBatch(this.c.transport, [
      call("ShareNotification/query", {
        accountId,
        sort: [{ property: "created", isAscending: true }],
      }),
      call("ShareNotification/get", {
        accountId,
        "#ids": { resultOf: "0", name: "ShareNotification/query", path: "/ids" },
      }, "1"),
    ], usingCapabilities(PRINCIPALS_CAPABILITY));
    const getResp = response.methodResponses?.find((r) => r[0] === "ShareNotification/get");
    if (!getResp) {
      const error = response.methodResponses?.find((r) => r[0] === "error")?.[1] as { description?: string } | undefined;
      throw new Error(error?.description || "Failed to load share notifications");
    }
    return getResp[1].list ?? [];
  }
  /** Acknowledges (destroys) share notifications that have been shown. */
  async destroyShareNotifications(ids: string[]): Promise<void> {
    if (ids.length === 0 || !this.supportsShareNotifications()) return;
    for (const batch of batched(ids, this.c.api.getMaxObjectsInSet())) {
      const response = await sendBatch(this.c.transport, [
        call("ShareNotification/set", { accountId: this.c.accountId, destroy: batch }),
      ], usingCapabilities(PRINCIPALS_CAPABILITY));
      confirmDismissal(response, "ShareNotification", "Failed to dismiss share notifications", batch);
    }
  }
  /**
   * Add, update, or remove a principal's rights on a calendar.
   * Pass `rights: null` to revoke access.
   */
  async setCalendarShare(
    calendarId: string,
    principalId: string,
    rights: CalendarRights | null,
    targetAccountId?: string,
  ): Promise<void> {
    const accountId = targetAccountId || this.c.api.getCalendarsAccountId();
    await this.setShareWith("Calendar/set", accountId, calendarId, principalId, rights, this.c.calendarUsing(), "Failed to update calendar share");
  }
  /**
   * Grants (`rights`) or revokes (`null`) a principal's access to one shared
   * object with a `shareWith/{principalId}` patch (RFC 9670). Throws unless
   * the server confirms it.
   */
  async setShareWith(
    method: SetMethod,
    accountId: string,
    id: string,
    principalId: string,
    rights: unknown,
    using: string[],
    failure: string,
    along: readonly string[] = [],
  ): Promise<void> {
    const change = { [`shareWith/${principalId}`]: rights };
    const response = await sendBatch(this.c.transport, [
      call(method, {
        accountId,
        update: Object.fromEntries([id, ...along].map((item) => [item, change])),
      }),
    ], using);

    const refused = methodErrorOf(answerAt(response));
    if (refused) throw new Error(refused.description || failure);
    const result = answerAt(response)?.[1];
    if (result?.notUpdated?.[id]) {
      throw new Error(result.notUpdated[id].description || failure);
    }
    if (!result?.updated || !(id in result.updated)) {
      throw new Error("Server did not confirm the share update");
    }
    const refusedAlong = along.map((item) => result.notUpdated?.[item]).find((error) => error && error.type !== "notFound");
    if (refusedAlong) throw new Error(refusedAlong.description || failure);
  }
  /**
   * Add, update, or remove a principal's rights on an address book.
   * Pass `rights: null` to revoke access.
   */
  async setAddressBookShare(
    addressBookId: string,
    principalId: string,
    rights: AddressBookRights | null,
    targetAccountId?: string,
  ): Promise<void> {
    const accountId = targetAccountId || this.c.api.getContactsAccountId();
    await this.setShareWith("AddressBook/set", accountId, addressBookId, principalId, rights, contacts.contactsUsing(this.c.transport), "Failed to update address book share");
  }
  // ── Mailbox sharing (urn:ietf:params:jmap:mail:share) ─────────────

  /** Whether the account's server accepts `shareWith` on Mailbox objects. */
  supportsMailboxSharing(accountId?: string): boolean {
    return this.c.api.hasAccountCapability(MAIL_SHARE_CAPABILITY, accountId || this.c.accountId);
  }
  /**
   * The current `shareWith` map of one folder. Fetched on demand (the share
   * dialog) rather than with every folder list: Stalwart omits shareWith from
   * Mailbox/get unless it is requested, and it is only needed here.
   */
  async getMailboxShareWith(mailboxId: string, accountId?: string): Promise<Record<string, MailboxRights> | null> {
    const targetAccountId = accountId || this.c.accountId;
    const result = await invoke(this.c.transport,
      call("Mailbox/get", {
        accountId: targetAccountId,
        ids: [mailboxId],
        properties: ["id", "shareWith"],
      }),
      { onError: 'throw', message: "Failed to load folder sharing", serverReason: 'description' }, ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", MAIL_SHARE_CAPABILITY],
    );
    const mailbox = ((result as { list?: Array<{ id: string; shareWith?: Record<string, MailboxRights> | null }> }).list ?? [])
      .find((mb) => mb.id === mailboxId);
    if (!mailbox) {
      throw new Error("Folder not found");
    }
    return mailbox.shareWith ?? null;
  }
  /**
   * Grants (`rights`) or revokes (`null`) a principal's access to a folder
   * via a `shareWith/{principalId}` patch, like the calendar / address book
   * variants. `along`: folders of the account that get the same change in the
   * same request (a team's notes go with its Inbox). One that is gone is
   * skipped; one the server refuses to change fails like the folder itself,
   * so nobody keeps an access the caller believes is taken.
   */
  async setMailboxShare(
    mailboxId: string,
    principalId: string,
    rights: MailboxRights | null,
    accountId?: string,
    along: readonly string[] = [],
  ): Promise<void> {
    await this.setShareWith(
      "Mailbox/set", accountId || this.c.accountId, mailboxId, principalId, rights,
      usingCapabilities(MAIL_CAPABILITY, MAIL_SHARE_CAPABILITY), "Failed to update folder share", along,
    );
  }
  /** Replaces a folder's whole `shareWith`. */
  async setMailboxShareWith(mailboxId: string, shareWith: Record<string, MailboxRights>, accountId?: string): Promise<void> {
    const result = await invoke(this.c.transport,
      call("Mailbox/set", { accountId: accountId || this.c.accountId, update: { [mailboxId]: { shareWith } } }),
      { onError: 'throw', message: "Failed to update folder share", jmap: true }, ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", MAIL_SHARE_CAPABILITY], { networkOnly: true },
    );
    const set = result as { notUpdated?: Record<string, JmapErrorInfo> };
    if (set.notUpdated?.[mailboxId]) throw jmapError("Failed to update folder share", set.notUpdated[mailboxId]);
  }
  // ── Sharing many items at once (the Delegates page) ──────────────

  /**
   * Whether the server keeps a folder's "mark as read" and keyword rights as
   * one right, so a read-only share can also flag mail. Stalwart does (a read
   * grant reads back with maySetKeywords); every Stalwart account lists
   * principals:owner (see keepsServerTextOrder).
   */
  sharesSeenWithKeywords(accountId?: string): boolean {
    return this.c.api.hasAccountCapability("urn:ietf:params:jmap:principals:owner", accountId);
  }
  /**
   * Every folder, calendar and address book of the user's own account with
   * its `shareWith`, and the files that are shared with someone. A type the
   * account can't share is left out; one whose read failed is in `failed`,
   * so the caller doesn't mistake it for "shared with nobody".
   */
  async getShareTargets(
    include: { calendars?: boolean; contacts?: boolean; files?: boolean } = {},
  ): Promise<{ targets: ShareTarget[]; failed: ShareKind[] }> {
    const calls: Call[] = [];
    const using = new Set<string>(["urn:ietf:params:jmap:core"]);
    const accounts: { mailbox?: string; calendar?: string; addressBook?: string } = {};
    if (this.supportsMailboxSharing()) {
      accounts.mailbox = this.c.accountId;
      calls.push(call("Mailbox/get", { accountId: this.c.accountId, ids: null, properties: ["id", "name", "role", "parentId", "shareWith"] }, "m"));
      for (const u of ["urn:ietf:params:jmap:mail", MAIL_SHARE_CAPABILITY]) using.add(u);
    }
    const calendarsAccountId = this.c.api.getCalendarsAccountId();
    if (include.calendars !== false && this.c.api.supportsCalendars(calendarsAccountId)) {
      accounts.calendar = calendarsAccountId;
      calls.push(call("Calendar/get", { accountId: calendarsAccountId, ids: null, properties: ["id", "name", "isDefault", "shareWith"] }, "c"));
      for (const u of this.c.calendarUsing()) using.add(u);
    }
    const contactsAccountId = this.c.api.getContactsAccountId();
    if (include.contacts !== false && this.c.api.supportsContacts(contactsAccountId)) {
      accounts.addressBook = contactsAccountId;
      calls.push(call("AddressBook/get", { accountId: contactsAccountId, ids: null, properties: ["id", "name", "isDefault", "shareWith"] }, "a"));
      for (const u of contacts.contactsUsing(this.c.transport)) using.add(u);
    }

    const readCollections = async (): Promise<{ targets: ShareTarget[]; failed: ShareKind[] }> => {
      if (calls.length === 0) return { targets: [], failed: [] };
      try {
        const response = await sendBatch(this.c.transport, calls, [...using]);
        return parseShareTargets(response.methodResponses, accounts);
      } catch (error) {
        console.error("Failed to read sharing:", error);
        return { targets: [], failed: Object.keys(accounts) as ShareKind[] };
      }
    };
    const filesAccountId = this.c.api.getFilesAccountId();
    const readFiles = async (): Promise<{ targets: ShareTarget[]; failed: ShareKind[] }> => {
      if (include.files === false || !this.c.api.supportsFiles(filesAccountId)) return { targets: [], failed: [] };
      try {
        const targets: ShareTarget[] = [];
        for (const node of await this.c.api.listAllFileNodes()) {
          if (!node.shareWith || Object.keys(node.shareWith).length === 0) continue;
          targets.push({ kind: "file", accountId: filesAccountId, id: node.id, name: node.name, parentId: node.parentId ?? null, shareWith: node.shareWith });
        }
        return { targets, failed: [] };
      } catch (error) {
        console.error("Failed to read file sharing:", error);
        return { targets: [], failed: ["file"] };
      }
    };
    // The file tree can take several requests; it is read alongside the rest.
    const [collections, fileTargets] = await Promise.all([readCollections(), readFiles()]);
    return { targets: [...collections.targets, ...fileTargets.targets], failed: [...collections.failed, ...fileTargets.failed] };
  }
  /**
   * Applies `shareWith` changes to many items in as few requests as the
   * server's limits allow, and says for each one whether it worked. Never
   * throws: a request that fails marks its items failed.
   */
  async applyShareChanges(changes: ShareChange[]): Promise<ShareChangeResult[]> {
    if (changes.length === 0) return [];
    const { calls, changesByCall } = buildShareSetCalls(changes, {
      maxObjectsInSet: this.c.api.getMaxObjectsInSet(),
    });
    const usingFor: Record<string, string[]> = {
      [SET_METHOD.mailbox]: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", MAIL_SHARE_CAPABILITY],
      [SET_METHOD.calendar]: this.c.calendarUsing(),
      [SET_METHOD.addressBook]: contacts.contactsUsing(this.c.transport),
      [SET_METHOD.file]: this.c.fileUsing(),
    };
    const results: ShareChangeResult[] = [];
    for (const group of batched(calls, this.c.api.getMaxCallsInRequest())) {
      const using = [...new Set(group.flatMap(([method]) => usingFor[method] ?? []))];
      try {
        const response = await sendBatch(this.c.transport, group, using);
        results.push(...readShareSetResults(group, changesByCall, response.methodResponses));
      } catch (error) {
        results.push(...failAll(group, changesByCall, error));
      }
    }
    return results;
  }
}
