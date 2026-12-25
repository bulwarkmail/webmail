/**
 * Changing mail in the Bulwark layer: keywords, moves, deletes, archiving
 * by the account's archive settings, emptying and moving a folder's
 * contents, spam, and importing a raw message.
 */
import { invoke, sendBatch, call, type Call } from "./core/batch";
import { IncompleteDeleteError } from "./delete-error";
import { ArchiveEmailsError } from "./archive-error";
import type { Mailbox } from "./types";
import { batched } from "./core/request-limits";
import { KEYWORD_SEEN, keywordPointer, pointerToken } from "./patch-pointer";
import { jmapError, type JmapErrorInfo } from "./core/errors";
import { starPatch } from "@/lib/flag-colors";
import type { ClientHost } from "./client-host";
import * as mail from "./core/mail";
import { type JmapResponse } from "./core/protocol";
import { answerAt, answerFor, assertSetSucceeded, expectResult, methodErrorOf, resultOf, type QueryResult, type GetResult } from "./core/calls";

export class MessageWriteSteps {
  constructor(private readonly c: ClientHost) {}

  // The keyword writers below check the Email/set outcome: the server refuses
  // a keyword per message in `notUpdated`, not as a request error. Stalwart
  // 1.0 refuses keywords over 128 bytes (invalidProperties) and more than 100
  // keywords on one message (tooManyKeywords); a read-only shared folder
  // refuses any. Unchecked, the UI showed the change until the next reload.

  async markAsRead(emailId: string, read: boolean = true, accountId?: string): Promise<void> {
    const targetAccountId = accountId || this.c.accountId;

    const response = await mail.sendEmailSet(this.c.transport, {
      accountId: targetAccountId,
      update: {
        [emailId]: {
          [keywordPointer(KEYWORD_SEEN)]: read ? true : null,
        },
      },
    });
    mail.assertEmailSetSucceeded(response, read ? "mark as read" : "mark as unread");
  }
  async batchMarkAsRead(emailIds: string[], read: boolean = true, accountId?: string): Promise<void> {
    if (emailIds.length === 0) return;

    const batches = batched(emailIds, this.c.api.getMaxObjectsInSet());
    const responses: JmapResponse[] = [];
    let requestError: unknown;
    for (const batch of batches) {
      const updates = Object.fromEntries(batch.map(id => [id, { [keywordPointer(KEYWORD_SEEN)]: read ? true : null }]));
      try {
        responses.push(await mail.sendEmailSet(this.c.transport, { accountId: accountId || this.c.accountId, update: updates }));
      } catch (error) {
        requestError = error;
        break;
      }
    }
    mail.assertEmailSetBatchesSucceeded(responses, batches, read ? "mark as read" : "mark as unread", requestError);
  }
  async toggleStar(emailId: string, starred: boolean, accountId?: string): Promise<void> {
    const response = await mail.sendEmailSet(this.c.transport, {
      accountId: accountId || this.c.accountId,
      update: {
        [emailId]: starPatch(starred),
      },
    });
    mail.assertEmailSetSucceeded(response, starred ? "star the email" : "unstar the email");
  }
  async updateEmailKeywords(emailId: string, keywords: Record<string, boolean>, accountId?: string): Promise<void> {
    // Every value of a full keyword map must be true (RFC 8621 section
    // 4.1.1). Callers start from local copies, where marking a message unread
    // or unstarred leaves `$seen: false` / `$flagged: false` behind.
    const keywordSet = Object.fromEntries(Object.entries(keywords).filter(([, value]) => value === true));
    const response = await mail.sendEmailSet(this.c.transport, {
      accountId: accountId || this.c.accountId,
      update: {
        [emailId]: {
          keywords: keywordSet,
        },
      },
    });
    mail.assertEmailSetSucceeded(response, "update keywords");
  }
  async setKeyword(emailId: string, keyword: string, accountId?: string): Promise<void> {
    const response = await mail.sendEmailSet(this.c.transport, {
      accountId: accountId || this.c.accountId,
      update: {
        [emailId]: {
          [keywordPointer(keyword)]: true,
        },
      },
    });
    mail.assertEmailSetSucceeded(response, `set ${keyword}`);
  }
  async removeKeyword(emailId: string, keyword: string, accountId?: string): Promise<void> {
    const response = await mail.sendEmailSet(this.c.transport, {
      accountId: accountId || this.c.accountId,
      update: {
        [emailId]: {
          [keywordPointer(keyword)]: null,
        },
      },
    });
    mail.assertEmailSetSucceeded(response, `remove ${keyword}`);
  }
  /**
   * Apply keyword PatchObject fragments in Email/set. `patch` can be shared
   * by the batch or chosen per message. Keys are `keywords/<name>` pointers
   * with true (add) or null (remove) values.
   */
  async batchUpdateKeywords(emailIds: string[], patch: Record<string, boolean | null> | ((id: string) => Record<string, boolean | null>), accountId?: string): Promise<void> {
    if (emailIds.length === 0 || (typeof patch !== 'function' && Object.keys(patch).length === 0)) return;
    const batches = batched(emailIds, this.c.api.getMaxObjectsInSet());
    const responses: JmapResponse[] = [];
    let requestError: unknown;
    for (const batch of batches) {
      const update = Object.fromEntries(batch.map(id => [id, typeof patch === 'function' ? patch(id) : { ...patch }]));
      try {
        responses.push(await mail.sendEmailSet(this.c.transport, { accountId: accountId || this.c.accountId, update }));
      } catch (error) {
        requestError = error;
        break;
      }
    }
    mail.assertEmailSetBatchesSucceeded(responses, batches, "update keywords", requestError);
  }
  async deleteEmail(emailId: string, accountId?: string): Promise<void> {
    const response = await mail.sendEmailSet(this.c.transport, {
      accountId: accountId || this.c.accountId,
      destroy: [emailId],
    });
    mail.assertEmailSetSucceeded(response, 'delete email');
  }
  async moveToTrash(emailId: string, trashMailboxId: string, accountId?: string, markAsRead?: boolean): Promise<void> {
    const targetAccountId = accountId || this.c.accountId;
    const patch: Record<string, unknown> = { mailboxIds: { [trashMailboxId]: true } };
    if (markAsRead) patch[keywordPointer(KEYWORD_SEEN)] = true;
    const response = await mail.sendEmailSet(this.c.transport, {
      accountId: targetAccountId,
      update: { [emailId]: patch },
    });
    mail.assertEmailSetSucceeded(response, 'move email to trash');
  }
  async batchDeleteEmails(emailIds: string[], accountId?: string): Promise<void> {
    if (emailIds.length === 0) return;

    const batches = batched(emailIds, this.c.api.getMaxObjectsInSet());
    const destroyedIds: string[] = [];
    for (const [index, batch] of batches.entries()) {
      let response: JmapResponse;
      try {
        response = await mail.sendEmailSet(this.c.transport, { accountId: accountId || this.c.accountId, destroy: batch });
      } catch (cause) {
        // The server may have applied this batch; only later batches are unsent.
        throw new IncompleteDeleteError({ destroyedIds, notDestroyed: {}, unknownIds: batch,
          unattemptedIds: batches.slice(index + 1).flat() }, cause);
      }
      const result = resultOf(answerAt(response), 'Email/set');
      const methodError = methodErrorOf(answerAt(response));
      const notDestroyed: Record<string, JmapErrorInfo> = {};
      const unknownIds: string[] = [];
      for (const id of batch) {
        if (result && Object.prototype.hasOwnProperty.call(result.notDestroyed ?? {}, id)) {
          notDestroyed[id] = result.notDestroyed[id];
        } else if (result && Array.isArray(result.destroyed) && result.destroyed.includes(id)) {
          destroyedIds.push(id);
        } else if (methodError) {
          notDestroyed[id] = methodError;
        } else {
          unknownIds.push(id);
        }
      }
      let cause: unknown;
      try {
        mail.assertEmailSetSucceeded(response, 'delete emails');
      } catch (error) {
        cause = error;
      }
      if (cause || Object.keys(notDestroyed).length > 0 || unknownIds.length > 0) {
        throw new IncompleteDeleteError({ destroyedIds, notDestroyed, unknownIds,
          unattemptedIds: batches.slice(index + 1).flat() },
        cause ?? new Error('Failed to delete emails: deletion was not confirmed'));
      }
    }
  }
  async batchMoveEmails(emailIds: string[], toMailboxId: string, accountId?: string, markAsRead?: boolean): Promise<void> {
    if (emailIds.length === 0) return;

    const buildPatch = () => {
      const patch: Record<string, unknown> = { mailboxIds: { [toMailboxId]: true } };
      if (markAsRead) patch[keywordPointer(KEYWORD_SEEN)] = true;
      return patch;
    };
    // A refused batch doesn't stop the others, and the error names every
    // message left where it was: the batches after one that failed used to
    // stay unsent while a caller counted them as moved.
    const batches = batched(emailIds, this.c.api.getMaxObjectsInSet());
    const responses: JmapResponse[] = [];
    let requestError: unknown;
    for (const batch of batches) {
      const updates = Object.fromEntries(batch.map(id => [id, buildPatch()]));
      try {
        responses.push(await mail.sendEmailSet(this.c.transport, { accountId: accountId || this.c.accountId, update: updates }));
      } catch (error) {
        requestError = error;
        break;
      }
    }
    mail.assertEmailSetBatchesSucceeded(responses, batches, 'move emails', requestError);
  }
  async batchArchiveEmails(
    emails: Array<{ id: string; receivedAt: string }>,
    archiveMailboxId: string,
    mode: 'single' | 'year' | 'month',
    existingMailboxes: Mailbox[],
    accountId?: string,
  ): Promise<void> {
    const updatedIds: string[] = [];
    try {
      await this.#archiveEmails(emails, archiveMailboxId, mode, existingMailboxes, accountId, updatedIds);
    } catch (error) {
      throw new ArchiveEmailsError(
        error instanceof Error ? error.message : 'Failed to archive emails',
        updatedIds,
        { cause: error },
      );
    }
  }
  #confirmArchivedEmails(
    entry: JmapResponse['methodResponses'][number] | undefined,
    requestedIds: string[],
    updatedIds: string[],
  ): void {
    const [name, result] = entry ?? [];
    if (name === 'Email/set') {
      updatedIds.push(...requestedIds.filter(id =>
        Object.prototype.hasOwnProperty.call(result?.updated ?? {}, id) && !result?.notUpdated?.[id],
      ));
    }
    mail.assertEmailSetSucceeded({ methodResponses: entry ? [entry] : [] } as JmapResponse, 'archive emails');
    if (requestedIds.some(id => !updatedIds.includes(id))) {
      throw new Error('Failed to archive emails: update was not confirmed');
    }
  }
  async #archiveEmails(
    emails: Array<{ id: string; receivedAt: string }>,
    archiveMailboxId: string,
    mode: 'single' | 'year' | 'month',
    existingMailboxes: Mailbox[],
    accountId: string | undefined,
    updatedIds: string[],
  ): Promise<void> {
    if (emails.length === 0) return;
    const targetAccountId = accountId || this.c.accountId;

    if (mode === 'single') {
      for (const batch of batched(emails, this.c.api.getMaxObjectsInSet())) {
        const response = await sendBatch(this.c.transport, [
          call('Email/set', {
            accountId: targetAccountId,
            update: Object.fromEntries(batch.map(e => [e.id, { mailboxIds: { [archiveMailboxId]: true } }])),
          }),
        ]);
        this.#confirmArchivedEmails(answerAt(response), batch.map(e => e.id), updatedIds);
      }
      return;
    }

    type Dest = { year: string; month?: string };
    const destFor = new Map<string, Dest>();
    for (const e of emails) {
      const d = new Date(e.receivedAt);
      const year = d.getFullYear().toString();
      const month = (d.getMonth() + 1).toString().padStart(2, '0');
      destFor.set(e.id, mode === 'year' ? { year } : { year, month });
    }

    // Resolve each destination folder to either an existing id or a creation-id reference ("#<cid>").
    const yearIdFor = new Map<string, string>();
    const monthIdFor = new Map<string, string>();
    const createEntries: Record<string, Record<string, unknown>> = {};

    const findExisting = (name: string, parentId: string) =>
      existingMailboxes.find(m =>
        m.accountId === targetAccountId &&
        m.name === name &&
        (m.parentId === parentId || m.parentId === (parentId.startsWith('#') ? undefined : parentId)),
      );

    for (const dest of destFor.values()) {
      if (!yearIdFor.has(dest.year)) {
        const existing = findExisting(dest.year, archiveMailboxId);
        if (existing) {
          yearIdFor.set(dest.year, existing.originalId || existing.id);
        } else {
          const cid = `year-${dest.year}`;
          createEntries[cid] = { name: dest.year, parentId: archiveMailboxId };
          yearIdFor.set(dest.year, `#${cid}`);
        }
      }

      if (mode === 'month' && dest.month) {
        const monthKey = `${dest.year}/${dest.month}`;
        if (!monthIdFor.has(monthKey)) {
          const yearRef = yearIdFor.get(dest.year)!;
          // Only look up existing month folders under real (non-creation-ref) year ids.
          const existingMonth = yearRef.startsWith('#')
            ? undefined
            : findExisting(dest.month, yearRef);
          if (existingMonth) {
            monthIdFor.set(monthKey, existingMonth.originalId || existingMonth.id);
          } else {
            const cid = `month-${dest.year}-${dest.month}`;
            createEntries[cid] = { name: dest.month, parentId: yearRef };
            monthIdFor.set(monthKey, `#${cid}`);
          }
        }
      }
    }

    const updates: Record<string, { mailboxIds: Record<string, true> }> = {};
    for (const [emailId, dest] of destFor.entries()) {
      const destId = mode === 'month' && dest.month
        ? monthIdFor.get(`${dest.year}/${dest.month}`)!
        : yearIdFor.get(dest.year)!;
      updates[emailId] = { mailboxIds: { [destId]: true } };
    }

    // Creation ids are scoped to the request that introduced them (RFC 8620
    // §3.3), so "#<cid>" only resolves in the request carrying the Mailbox/set:
    // the folders are created alongside the first batch of messages, and the
    // ids they were assigned are substituted into every later batch.
    const updateBatches = batched(Object.entries(updates), this.c.api.getMaxObjectsInSet());
    const hasCreates = Object.keys(createEntries).length > 0;
    let createdIdFor: Record<string, string> = {};

    for (let i = 0; i < updateBatches.length; i++) {
      const batch: Array<[string, { mailboxIds: Record<string, true> }]> = i === 0
        ? updateBatches[i]
        : updateBatches[i].map(([emailId, patch]) => {
          const [destId] = Object.keys(patch.mailboxIds);
          const resolved = createdIdFor[destId];
          return [emailId, resolved ? { mailboxIds: { [resolved]: true } as Record<string, true> } : patch];
        });

      const methodCalls: Call[] = [];
      const withCreates = hasCreates && i === 0;
      if (withCreates) {
        methodCalls.push(call('Mailbox/set', { accountId: targetAccountId, create: createEntries }));
      }
      methodCalls.push(call('Email/set', { accountId: targetAccountId, update: Object.fromEntries(batch) }, String(methodCalls.length)));

      const response = await sendBatch(this.c.transport, methodCalls);

      let emailError: unknown;
      try {
        this.#confirmArchivedEmails(response.methodResponses?.[withCreates ? 1 : 0], batch.map(([id]) => id), updatedIds);
      } catch (error) {
        emailError = error;
      }

      if (withCreates) {
        const error = methodErrorOf(answerAt(response));
        if (error) {
          throw new Error(`Failed to create archive folders: ${error.description || error.type || 'unknown error'}`);
        }
        const mailboxResult = answerAt(response)?.[1];
        const notCreated = mailboxResult?.notCreated as Record<string, { type?: string; properties?: string[]; description?: string }> | undefined;
        const failures = notCreated ? Object.entries(notCreated) : [];
        if (failures.length > 0) {
          const [cid, err] = failures[0];
          const parts = [err.type || 'unknown'];
          if (err.properties?.length) parts.push(`properties=[${err.properties.join(', ')}]`);
          if (err.description) parts.push(err.description);
          throw new Error(`Failed to create archive folder '${cid}': ${parts.join(' – ')}`);
        }
        const created = (mailboxResult?.created || {}) as Record<string, { id?: string }>;
        createdIdFor = Object.fromEntries(
          Object.entries(created)
            .filter(([, mailbox]) => !!mailbox?.id)
            .map(([cid, mailbox]) => [`#${cid}`, mailbox.id!]),
        );
      }
      if (emailError) throw emailError;
    }
  }
  async moveEmail(emailId: string, toMailboxId: string, accountId?: string): Promise<void> {
    const targetAccountId = accountId || this.c.accountId;
    const response = await mail.sendEmailSet(this.c.transport, {
      accountId: targetAccountId,
      update: {
        [emailId]: {
          mailboxIds: { [toMailboxId]: true },
        },
      },
    });

    // A refusal of the whole call is as much a failed move as a refused message.
    const refused = methodErrorOf(answerAt(response));
    if (refused) throw jmapError(`Failed to move email: ${refused.description || refused.type || 'unknown error'}`, refused);
    // No answer at all is no more a move than a refusal.
    if (!answerAt(response)) throw new Error('Failed to move email: no response');
    const result = answerAt(response)?.[1];
    if (result?.notUpdated?.[emailId]) {
      throw new Error(`Failed to move email: ${result.notUpdated[emailId].type || 'unknown error'}`);
    }
  }
  async addEmailToMailbox(emailId: string, mailboxId: string, accountId?: string): Promise<void> {
    const response = await mail.sendEmailSet(this.c.transport, {
      accountId: accountId || this.c.accountId,
      update: { [emailId]: { [`mailboxIds/${pointerToken(mailboxId)}`]: true } },
    });
    assertSetSucceeded(response, 'Failed to add to folder');
  }
  async removeEmailsFromMailbox(emailIds: string[], mailboxId: string, accountId?: string): Promise<void> {
    if (emailIds.length === 0) return;
    // A pointer patch, not a full mailboxIds replacement: the other mailboxes
    // the message is in stay as the server has them, even when the copy the
    // client holds is out of date.
    const patch = { [`mailboxIds/${pointerToken(mailboxId)}`]: null };
    for (const batch of batched(emailIds, this.c.api.getMaxObjectsInSet())) {
      const update = Object.fromEntries(batch.map(id => [id, { ...patch }]));
      const response = await mail.sendEmailSet(this.c.transport, { accountId: accountId || this.c.accountId, update });
      assertSetSucceeded(response, 'Failed to remove from folder');
    }
  }
  async restoreEmails(emails: Array<{ id: string; mailboxIds: Record<string, boolean>; seen?: boolean; spam?: Record<string, boolean> }>, accountId?: string): Promise<void> {
    if (emails.length === 0) return;
    for (const batch of batched(emails, this.c.api.getMaxObjectsInSet())) {
      const update = Object.fromEntries(batch.map(email => [email.id, {
        mailboxIds: email.mailboxIds,
        ...(email.seen === undefined ? {} : { [keywordPointer(KEYWORD_SEEN)]: email.seen ? true : null }),
        ...Object.fromEntries(Object.entries(email.spam ?? {}).map(([keyword, on]) => [keywordPointer(keyword), on ? true : null])),
      }]));
      const response = await mail.sendEmailSet(this.c.transport, { accountId: accountId || this.c.accountId, update });
      assertSetSucceeded(response, 'Failed to restore emails');
    }
  }
  async emptyMailbox(mailboxId: string, accountId?: string): Promise<number> {
    const targetAccountId = accountId || this.c.accountId;
    const batchSize = Math.min(500, this.c.api.getMaxObjectsInSet());
    const destroyedIds: string[] = [];
    const notDestroyed: Record<string, JmapErrorInfo> = {};
    let unknownIds: string[] = [];
    let refusal: unknown;

    // A short page is the tail only after every destroy in it was confirmed.
    // Email/query can omit total, so a full page always needs another query.
    // Messages the server refuses stay in the folder and come back in the next
    // page: keep going while a page deletes something, so one refused message
    // doesn't keep the rest of the folder.
    try {
      while (true) {
        unknownIds = [];
        const response = await sendBatch(this.c.transport, [
          call("Email/query", {
            accountId: targetAccountId,
            filter: { inMailbox: mailboxId },
            limit: batchSize,
          }),
          call("Email/set", {
            accountId: targetAccountId,
            "#destroy": { resultOf: "0", name: "Email/query", path: "/ids" },
          }, "1"),
        ]);

        const [queryName, query] = answerFor(response, "0") ?? [];
        const [setName, result] = answerFor(response, "1") ?? [];
        const ids: string[] | undefined = queryName === "Email/query" && Array.isArray(query?.ids) ? query.ids : undefined;
        const refused: Record<string, JmapErrorInfo> = (setName === "Email/set" && result?.notDestroyed) || {};
        const destroyed = new Set<string>(setName === "Email/set" && Array.isArray(result?.destroyed) ? result.destroyed : []);
        let destroyedNow = 0;
        for (const id of ids ?? []) {
          if (Object.hasOwn(refused, id)) {
            notDestroyed[id] = refused[id];
          } else if (destroyed.has(id)) {
            delete notDestroyed[id];
            destroyedIds.push(id);
            destroyedNow++;
          } else {
            unknownIds.push(id);
          }
        }
        if (!ids || setName !== "Email/set" || unknownIds.length > 0) {
          assertSetSucceeded(response, 'Failed to empty folder');
          throw new Error('Failed to empty folder');
        }
        try {
          assertSetSucceeded(response, 'Failed to empty folder');
        } catch (error) {
          refusal = error;
        }
        if (ids.length < batchSize || destroyedNow === 0) break;
      }
    } catch (error) {
      if (destroyedIds.length === 0) throw error;
      // The current page's ids are unavailable if its response was lost.
      throw new IncompleteDeleteError({ destroyedIds, notDestroyed, unknownIds, unattemptedIds: [] }, error);
    }
    if (refusal) {
      if (destroyedIds.length === 0) throw refusal;
      throw new IncompleteDeleteError({ destroyedIds, notDestroyed, unknownIds: [], unattemptedIds: [] }, refusal);
    }
    return destroyedIds.length;
  }
  async moveMailboxContents(
    fromMailboxId: string,
    toMailboxId: string,
    accountId?: string,
    markAsRead?: boolean,
  ): Promise<number> {
    const targetAccountId = accountId || this.c.accountId;
    const batchSize = Math.min(500, this.c.api.getMaxObjectsInGet(), this.c.api.getMaxObjectsInSet());
    const patch: Record<string, unknown> = { mailboxIds: { [toMailboxId]: true } };
    if (markAsRead) patch[keywordPointer(KEYWORD_SEEN)] = true;
    const movedIds: string[] = [];
    const notMoved: Record<string, JmapErrorInfo> = {};
    let refusal: unknown;

    // Moved emails leave the folder, so the next query returns the next page.
    // `update` is keyed by id and cannot take a result reference, hence the
    // separate query per batch. As in emptyMailbox, messages the server
    // refuses stay and come back in the next page: keep going while a page
    // moves something, and report what moved (IncompleteDeleteError), so one
    // refused message doesn't keep the rest of the folder.
    try {
      while (true) {
        const query = await invoke(this.c.transport,
          call("Email/query", {
            accountId: targetAccountId,
            filter: { inMailbox: fromMailboxId },
            limit: batchSize,
          }),
          { onError: 'fail', what: 'Email/query' },
        );
        const ids = query.ids || [];
        if (ids.length === 0) break;

        const setResponse = await mail.sendEmailSet(this.c.transport, {
          accountId: targetAccountId,
          update: Object.fromEntries(ids.map(id => [id, patch])),
        });
        const [setName, result] = answerAt(setResponse) ?? [];
        const updated: Record<string, unknown> = (setName === "Email/set" && result?.updated) || {};
        const refused: Record<string, JmapErrorInfo> = (setName === "Email/set" && result?.notUpdated) || {};
        let movedNow = 0;
        let unconfirmed = setName !== "Email/set";
        for (const id of ids) {
          if (Object.hasOwn(refused, id)) {
            notMoved[id] = refused[id];
          } else if (Object.hasOwn(updated, id)) {
            delete notMoved[id];
            movedIds.push(id);
            movedNow++;
          } else {
            unconfirmed = true;
          }
        }
        if (unconfirmed) {
          mail.assertEmailSetSucceeded(setResponse, 'move the folder contents');
          throw new Error('Failed to move the folder contents');
        }
        try {
          mail.assertEmailSetSucceeded(setResponse, 'move the folder contents');
        } catch (error) {
          refusal = error;
        }
        if (ids.length < batchSize || movedNow === 0) break;
      }
    } catch (error) {
      if (movedIds.length === 0) throw error;
      throw new IncompleteDeleteError({ destroyedIds: movedIds, notDestroyed: notMoved, unknownIds: [], unattemptedIds: [] }, error);
    }
    if (refusal) {
      if (movedIds.length === 0) throw refusal;
      throw new IncompleteDeleteError({ destroyedIds: movedIds, notDestroyed: notMoved, unknownIds: [], unattemptedIds: [] }, refusal);
    }
    return movedIds.length;
  }
  async markMailboxAsRead(mailboxId: string, accountId?: string): Promise<number> {
    const targetAccountId = accountId || this.c.accountId;
    const pageSize = Math.min(500, this.c.api.getMaxObjectsInSet());
    let totalMarked = 0;
    let hasMore = true;

    while (hasMore) {
      const query = await invoke(this.c.transport,
        call("Email/query", {
          accountId: targetAccountId,
          filter: {
            operator: "AND",
            conditions: [
              { inMailbox: mailboxId },
              { notKeyword: KEYWORD_SEEN },
            ],
          },
          limit: pageSize,
        }),
        { onError: 'fail', what: 'Email/query' },
      );
      const ids = query.ids || [];
      if (ids.length === 0) break;

      const updates = Object.fromEntries(
        ids.map((id) => [id, { [keywordPointer(KEYWORD_SEEN)]: true }])
      );

      // A refused update leaves the ids unread, and the next query would
      // return them again forever.
      const setResponse = await mail.sendEmailSet(this.c.transport, { accountId: targetAccountId, update: updates });
      mail.assertEmailSetSucceeded(setResponse, "mark the folder as read");

      totalMarked += ids.length;
      hasMore = ids.length === pageSize;
    }

    return totalMarked;
  }
  async markAllAsRead(excludeMailboxIds: string[] = [], accountId?: string): Promise<number> {
    const targetAccountId = accountId || this.c.accountId;
    const excludeSet = new Set(excludeMailboxIds);
    const pageSize = Math.min(500, this.c.api.getMaxObjectsInGet(), this.c.api.getMaxObjectsInSet());
    let totalMarked = 0;
    let hasMore = true;
    let position = 0;

    while (hasMore) {
      const response = await sendBatch(this.c.transport, [
        call("Email/query", {
          accountId: targetAccountId,
          filter: { notKeyword: KEYWORD_SEEN },
          limit: pageSize,
          position,
        }),
        call("Email/get", {
          accountId: targetAccountId,
          "#ids": { resultOf: "0", name: "Email/query", path: "/ids" },
          properties: ["id", "mailboxIds"],
        }, "1"),
      ]);

      const query = expectResult<QueryResult>(response, 'Email/query', { onError: 'fail', what: 'Email/query' });
      const ids = query.ids || [];
      if (ids.length === 0) break;

      // With exclusions we need each message's mailbox membership. A
      // refused lookup cannot tell us that every message was excluded.
      const targetIds = excludeSet.size === 0
        ? ids
        : (expectResult<GetResult<{ id: string; mailboxIds?: Record<string, boolean> }>>(
            response, 'Email/get', { onError: 'fail', what: 'Email/get' }, 1,
          ).list || [])
            .filter(e => {
              const mbIds = e.mailboxIds ? Object.keys(e.mailboxIds) : [];
              return mbIds.some(id => !excludeSet.has(id));
            })
            .map(e => e.id);

      if (targetIds.length > 0) {
        const updates = Object.fromEntries(
          targetIds.map((id) => [id, { [keywordPointer(KEYWORD_SEEN)]: true }])
        );
        const setResponse = await mail.sendEmailSet(this.c.transport, { accountId: targetAccountId, update: updates });
        mail.assertEmailSetSucceeded(setResponse, "mark all as read");
        totalMarked += targetIds.length;
      }

      hasMore = ids.length === pageSize;
      // Marked messages drop out of the "unread" query, so the next page
      // starts after the ones left unread (excluded folders) only. Advancing
      // by the whole page skipped a page of unread mail every round.
      position += ids.length - targetIds.length;
    }

    return totalMarked;
  }
  /** `keywords`: more keywords to set in the same patch ($phishing for a phishing report). */
  async markAsSpam(emailId: string, accountId?: string, markAsRead?: boolean, keywords?: string[]): Promise<void> {
    const targetAccountId = accountId || this.c.accountId;

    const mailboxes = await this.c.api.getMailboxes(accountId);
    const junkMailbox = mailboxes.find(m => {
      if (accountId) {
        return m.role === 'junk' && m.accountId === accountId;
      }
      return m.role === 'junk' && !m.isShared;
    });

    if (!junkMailbox) {
      throw new Error('Junk mailbox not found');
    }

    const mailboxId = accountId && junkMailbox.originalId
      ? junkMailbox.originalId
      : junkMailbox.id;

    // Move + flag in one patch so other JMAP clients (and the server's spam
    // classifier) see the message as junk, not just filed in Junk. (#850)
    const patch: Record<string, unknown> = {
      mailboxIds: { [mailboxId]: true },
      "keywords/$junk": true,
      "keywords/$notjunk": null,
    };
    if (markAsRead) patch[keywordPointer(KEYWORD_SEEN)] = true;
    for (const keyword of keywords ?? []) patch[keywordPointer(keyword)] = true;

    const response = await mail.sendEmailSet(this.c.transport, {
      accountId: targetAccountId,
      update: { [emailId]: patch },
    });
    mail.assertEmailSetSucceeded(response, "mark as spam");
  }
  /** `clearKeywords`: more keywords to remove in the same patch ($phishing when a report is undone). */
  async undoSpam(emailId: string, originalMailboxId: string, accountId?: string, clearKeywords?: string[]): Promise<void> {
    const targetAccountId = accountId || this.c.accountId;

    const patch: Record<string, unknown> = {
      mailboxIds: { [originalMailboxId]: true },
      // Moving alone leaves $junk set, so the message shows up in the
      // Inbox while still flagged as junk for every other client. (#850)
      "keywords/$junk": null,
      "keywords/$notjunk": true,
    };
    for (const keyword of clearKeywords ?? []) patch[keywordPointer(keyword)] = null;
    const response = await mail.sendEmailSet(this.c.transport, {
      accountId: targetAccountId,
      update: { [emailId]: patch },
    });
    mail.assertEmailSetSucceeded(response, "mark as not spam");
  }
  /**
   * Import a raw RFC822 message (referenced by a previously-uploaded blob) into
   * one or more mailboxes. Returns the new email id. Used for sending MDNs,
   * where the exact MIME bytes must be preserved (Email/set can't express a
   * multipart/report report-type parameter reliably).
   */
  async importEmail(
    blobId: string,
    mailboxIds: Record<string, boolean>,
    keywords?: Record<string, boolean>,
    accountId?: string
  ): Promise<string | null> {
    const targetAccountId = accountId || this.c.accountId;
    const creationId = `imp-${Date.now()}`;
    const response = await sendBatch(this.c.transport, [
      call("Email/import", {
        accountId: targetAccountId,
        emails: {
          [creationId]: { blobId, mailboxIds, keywords: keywords || { [KEYWORD_SEEN]: true } },
        },
      }),
    ]);
    const res = answerAt(response);
    if (res?.[0] !== "Email/import") {
      console.error('Email/import: unexpected response', res);
      return null;
    }
    const payload = res[1] as {
      created?: Record<string, { id: string }>;
      notCreated?: Record<string, { type?: string; description?: string }>;
    };
    const created = payload?.created?.[creationId];
    if (!created) {
      const reason = payload?.notCreated?.[creationId];
      console.error('Email/import failed:', reason || payload);
      throw new Error(`Email/import: ${reason?.description || reason?.type || 'unknown error'}`);
    }
    return created.id;
  }
}
