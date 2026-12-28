/**
 * What a changed scope means for kept mail. Tightened: what falls outside goes
 * right away, without the network and without fetching what stays. Loosened:
 * the next pass lists the wider window, keeping every body already here.
 */

import type { ScopeChange, StoreUsagePart, SyncContext } from '../area';
import { deleteEmailRow } from './records';

const DELETE_BATCH = 200;

/** Other calls and syncs get a turn between batches. */
const breathe = () => new Promise((resolve) => setTimeout(resolve, 0));

function cutoff(ctx: SyncContext, days: number): number {
  return ctx.now() - days * 86_400_000;
}

function widened(previous: number | null, next: number | null): boolean {
  if (previous === null) return false;
  return next === null || next > previous;
}

/** Deletes one account's messages in batches, up to a time or all of them. Says whether any went. */
async function deleteMessages(ctx: SyncContext, jmap: string, before: number | null): Promise<boolean> {
  const older = before === null ? '' : 'AND received_at < ?';
  let removed = false;
  while (!ctx.stopped()) {
    // A draft only on this device has no other copy, and one can be saved
    // between two batches. A change waiting for any other message goes out by
    // its id, whether it's kept or not.
    const spared = ctx.sparedRecords(jmap, 'Email');
    const notSpared = spared.length > 0 ? `AND id NOT IN (${spared.map(() => '?').join(', ')})` : '';
    const rows = ctx.db.all<{ rowid: number }>(
      `SELECT rowid FROM email WHERE jmap = ? ${older} ${notSpared} LIMIT ?`,
      [jmap, ...(before === null ? [] : [before]), ...spared, DELETE_BATCH],
    );
    if (rows.length === 0) break;
    ctx.db.transaction(() => {
      for (const row of rows) deleteEmailRow(ctx.db, Number(row.rowid));
    });
    removed = true;
    await breathe();
  }
  return removed;
}

/** The session no longer lists this account. A draft that's only on this device stays: it has no other copy. */
export async function forgetMail(ctx: SyncContext, jmap: string): Promise<void> {
  const removed = await deleteMessages(ctx, jmap, null);
  if (ctx.stopped()) return;
  ctx.db.transaction(() => {
    ctx.db.run('DELETE FROM thread WHERE jmap = ? AND id NOT IN (SELECT thread_id FROM email WHERE jmap = ? AND thread_id IS NOT NULL)', [jmap, jmap]);
    for (const table of ['blob_chunk', 'blob']) {
      ctx.db.run(`DELETE FROM ${table} WHERE jmap = ? AND blob_id NOT IN (SELECT blob_id FROM email_part WHERE jmap = ?)`, [jmap, jmap]);
    }
  });
  if (removed) ctx.emit({ type: 'changed', account: ctx.account, collections: ['Email', 'Mailbox', 'Thread'] });
}

async function pruneWindow(ctx: SyncContext, days: number): Promise<void> {
  const before = cutoff(ctx, days);
  let removed = false;
  for (const { jmap } of ctx.db.all<{ jmap: string }>('SELECT DISTINCT jmap FROM email')) {
    if (await deleteMessages(ctx, jmap, before)) removed = true;
    if (ctx.stopped()) return;
  }
  if (removed) ctx.emit({ type: 'changed', account: ctx.account, collections: ['Email'] });
}

export async function applyMailScope(ctx: SyncContext, { previous, next }: ScopeChange): Promise<void> {
  // First, in case this gets interrupted: a pass under way pages by the old
  // window, so it starts over, tighter or wider.
  if (previous && previous.days !== next.days) {
    ctx.db.transaction(() => {
      for (const { jmap, state, phase } of ctx.db.all<{ jmap: string; state: string | null; phase: string | null }>("SELECT jmap, state, phase FROM sync_state WHERE type = 'Email'")) {
        if (phase === 'list' || (state && widened(previous.days, next.days))) ctx.setSyncState(jmap, 'Email', { state: null, phase: null, cursor: null });
      }
    });
  }
  if (next.days !== null) await pruneWindow(ctx, next.days);
}

/** Message text and the search index aren't counted here: they are what's left of the file. */
export function mailUsage(ctx: Pick<SyncContext, 'db'>): StoreUsagePart[] {
  const blobs = ctx.db.get<{ bytes: number | null; items: number }>('SELECT SUM(size) AS bytes, COUNT(*) AS items FROM blob');
  const messages = ctx.db.get<{ items: number }>('SELECT COUNT(*) AS items FROM email');
  return [
    { part: 'mail', bytes: 0, items: Number(messages?.items ?? 0) },
    { part: 'attachments', bytes: Number(blobs?.bytes ?? 0), items: Number(blobs?.items ?? 0) },
  ];
}
