/**
 * Team notes in the Bulwark layer: notes on a message of a team mailbox,
 * kept as messages in a hidden notes folder of that mailbox.
 */
import { invoke, sendBatch, call } from "./core/batch";
import type { MailboxRights } from "./types";
import { batched } from "./core/request-limits";
import { debug } from "@/lib/debug";
import { jmapError, type JmapErrorInfo } from "./core/errors";
import type { ClientHost } from "./client-host";
import { answerAt } from "./core/calls";
import { MAIL_CAPABILITY, MAIL_SHARE_CAPABILITY, usingCapabilities } from "./core/protocol";

export class TeamNoteSteps {
  constructor(private readonly c: ClientHost) {}

  // ── Team notes (lib/team-mailboxes) ──────────────────────────────
  // Always the server's word (networkOnly): notes are never kept on the
  // device, so an offline answer would wrongly say "no notes".

  /** Email/query of team notes, newest first, and Email/get of the page, in one request. */
  async queryTeamNotes(
    accountId: string,
    filter: Record<string, unknown>,
    options: { limit: number; position?: number; properties: readonly string[] },
  ): Promise<{ ids: string[]; list: Array<Record<string, unknown>>; total?: number; state?: string }> {
    const response = await sendBatch(this.c.transport, [
      call("Email/query", {
        accountId, filter, sort: [{ property: "receivedAt", isAscending: false }],
        position: options.position ?? 0, limit: options.limit, calculateTotal: true,
      }, "q"),
      call("Email/get", {
        accountId, "#ids": { resultOf: "q", name: "Email/query", path: "/ids" }, properties: [...options.properties],
      }, "g"),
    ], undefined, { networkOnly: true });
    const [qName, query] = answerAt(response) ?? [];
    const [gName, get] = answerAt(response, 1) ?? [];
    if (qName !== "Email/query") throw jmapError("Failed to load notes", query as JmapErrorInfo);
    if (gName !== "Email/get") throw jmapError("Failed to load notes", get as JmapErrorInfo);
    const q = query as { ids?: string[]; total?: number };
    const g = get as { list?: Array<Record<string, unknown>>; state?: string };
    return { ids: q.ids ?? [], list: g.list ?? [], total: q.total, state: g.state };
  }
  /** Email/get of team notes by id; with `text`, their plain text too. */
  async getTeamNotes(
    accountId: string,
    ids: readonly string[],
    properties: readonly string[],
    options: { text?: boolean } = {},
  ): Promise<{ list: Array<Record<string, unknown>>; state?: string; notFound: string[] }> {
    const list: Array<Record<string, unknown>> = [];
    const notFound: string[] = [];
    let state: string | undefined;
    // No ids still asks once: the answer's state is a baseline for Email/changes.
    const batches = ids.length > 0 ? batched([...ids], this.c.api.getMaxObjectsInGet()) : [[]];
    for (const batch of batches) {
      const result = await invoke(this.c.transport,
        call("Email/get", {
          accountId, ids: batch,
          properties: [...properties, ...(options.text ? ["textBody", "bodyValues"] : [])],
          ...(options.text ? { fetchTextBodyValues: true, maxBodyValueBytes: 65536 } : {}),
        }, "g"),
        { onError: 'throw', message: "Failed to load notes", jmap: true }, undefined, { networkOnly: true },
      );
      list.push(...(result.list ?? []));
      notFound.push(...(result.notFound ?? []));
      state = result.state ?? state;
    }
    return { list, state, notFound };
  }
  /**
   * Creates one note (lib/team-mailboxes/note-format.ts buildNoteEmail).
   * Throws a JmapError whose type says why (forbidden, overQuota, ...).
   */
  async createTeamNote(accountId: string, email: Record<string, unknown>): Promise<{ id: string; threadId?: string }> {
    const result = await invoke(this.c.transport,
      call("Email/set", { accountId, create: { note: email } }),
      { onError: 'throw', message: "Failed to save the note", jmap: true }, undefined, { networkOnly: true },
    );
    const created = result.created?.note;
    if (!created) throw jmapError("Failed to save the note", result.notCreated?.note ?? null);
    return { id: created.id, threadId: created.threadId };
  }
  /** Destroys one note for good (never to Trash). */
  async destroyTeamNote(accountId: string, id: string): Promise<void> {
    const result = await invoke(this.c.transport,
      call("Email/set", { accountId, destroy: [id] }),
      { onError: 'throw', message: "Failed to delete the note", jmap: true }, undefined, { networkOnly: true },
    );
    if (!result.destroyed?.includes(id)) throw jmapError("Failed to delete the note", result.notDestroyed?.[id] ?? null);
  }
  /**
   * Creates the "Team notes" folder at the root of a group account,
   * unsubscribed (IMAP clients that show only subscribed folders hide it),
   * then gives it the Inbox's sharing so whoever reads the team mailbox reads
   * its notes. Returns the new folder's raw id. A sharing failure doesn't
   * undo the folder.
   */
  async createTeamNotesFolder(accountId: string, name: string, shareWith: Record<string, MailboxRights> | null): Promise<string> {
    const result = await invoke(this.c.transport,
      call("Mailbox/set", { accountId, create: { notes: { name, isSubscribed: false } } }),
      { onError: 'throw', message: "Failed to create the notes folder", jmap: true }, undefined, { networkOnly: true },
    );
    const id = result.created?.notes?.id;
    if (!id) throw jmapError("Failed to create the notes folder", result.notCreated?.notes ?? null);
    this.c.hideFolders(accountId, [id]);
    if (shareWith && Object.keys(shareWith).length > 0) {
      await this.c.api.setMailboxShareWith(id, shareWith, accountId).catch((error) => {
        debug.warn('jmap', 'Could not share the team notes folder like the Inbox:', error);
      });
    }
    return id;
  }
  /**
   * Takes back what the notes folders give someone that the Inbox doesn't: a
   * person who lost the Inbox, or a right on it, keeps no more on the notes.
   * It never gives anything. One request, and a second one when something
   * goes. Only for a user who may share these folders: others get no sharing
   * to compare from the server.
   */
  async trimTeamNotesSharing(accountId: string, inboxId: string, folderIds: readonly string[]): Promise<void> {
    if (folderIds.length === 0) return;
    const using = usingCapabilities(MAIL_CAPABILITY, MAIL_SHARE_CAPABILITY);
    const { list } = await invoke(this.c.transport,
      call("Mailbox/get", { accountId, ids: [inboxId, ...folderIds], properties: ["id", "shareWith"] }),
      { onError: 'throw', message: "Failed to load folder sharing", jmap: true }, using, { networkOnly: true },
    ) as { list?: Array<{ id: string; shareWith?: Record<string, MailboxRights> | null }> };
    const inbox = list?.find((folder) => folder.id === inboxId)?.shareWith;
    // Not told: nothing to compare with. `null` is nobody.
    if (inbox === undefined) return;
    const given = new Map(Object.entries(inbox ?? {}));

    const update: Record<string, Record<string, unknown>> = Object.create(null);
    for (const folder of list ?? []) {
      if (!folderIds.includes(folder.id)) continue;
      for (const [principalId, rights] of Object.entries(folder.shareWith ?? {})) {
        const onInbox = given.get(principalId);
        const kept = Object.fromEntries(Object.entries(rights)
          .map(([right, on]) => [right, on && onInbox?.[right as keyof MailboxRights] === true]));
        if (Object.entries(rights).every(([right, on]) => kept[right] === on)) continue;
        (update[folder.id] ??= {})[`shareWith/${principalId}`] = Object.values(kept).some(Boolean) ? kept : null;
      }
    }
    if (Object.keys(update).length === 0) return;
    const result = await invoke(this.c.transport,
      call("Mailbox/set", { accountId, update }),
      { onError: 'throw', message: "Failed to update folder share", jmap: true }, using, { networkOnly: true },
    );
    const [refused] = Object.values(result.notUpdated ?? {});
    if (refused) throw jmapError("Failed to update folder share", refused);
  }
}
