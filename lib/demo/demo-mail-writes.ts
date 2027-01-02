import type { KeywordMigration } from '@/lib/jmap/client-interface';
import type { Mailbox } from '@/lib/jmap/types';
import { STAR_KEYWORDS } from '@/lib/flag-colors';
import { DemoDomain } from './demo-domain';

export class DemoMailWrites extends DemoDomain {
  // ── Email mutations ───────────────────────────────────────────

  async markAsRead(emailId: string, read: boolean = true): Promise<void> {
    const email = this.data.emails.find(e => e.id === emailId);
    if (!email) return;
    if (read) {
      email.keywords.$seen = true;
    } else {
      delete email.keywords.$seen;
    }
    this.host.recalcMailboxCounts();
  }

  async batchMarkAsRead(emailIds: string[], read: boolean = true, _accountId?: string): Promise<void> {
    for (const id of emailIds) {
      const email = this.data.emails.find(e => e.id === id);
      if (email) {
        if (read) email.keywords.$seen = true;
        else delete email.keywords.$seen;
      }
    }
    this.host.recalcMailboxCounts();
  }

  async toggleStar(emailId: string, starred: boolean, _accountId?: string): Promise<void> {
    const email = this.data.emails.find(e => e.id === emailId);
    if (!email) return;
    if (starred) email.keywords.$flagged = true;
    else for (const keyword of STAR_KEYWORDS) delete email.keywords[keyword];
  }

  async updateEmailKeywords(emailId: string, keywords: Record<string, boolean>): Promise<void> {
    const email = this.data.emails.find(e => e.id === emailId);
    if (email) email.keywords = Object.fromEntries(Object.entries(keywords).filter(([, value]) => value === true));
  }

  async setKeyword(emailId: string, keyword: string): Promise<void> {
    const email = this.data.emails.find(e => e.id === emailId);
    if (email) email.keywords[keyword] = true;
  }

  async removeKeyword(emailId: string, keyword: string): Promise<void> {
    const email = this.data.emails.find(e => e.id === emailId);
    if (email) delete email.keywords[keyword];
  }

  async batchUpdateKeywords(emailIds: string[], patch: Record<string, boolean | null> | ((id: string) => Record<string, boolean | null>)): Promise<void> {
    for (const id of emailIds) {
      const email = this.data.emails.find(e => e.id === id);
      if (!email) continue;
      for (const [pointer, value] of Object.entries(typeof patch === 'function' ? patch(id) : patch)) {
        const keyword = pointer.startsWith('keywords/') ? pointer.slice('keywords/'.length) : pointer;
        if (value === null || value === false) delete email.keywords[keyword];
        else email.keywords[keyword] = true;
      }
    }
  }

  async migrateKeyword(oldKeyword: string, newKeyword: string): Promise<KeywordMigration> {
    let migrated = 0;
    for (const email of this.data.emails) {
      if (email.keywords[oldKeyword]) {
        delete email.keywords[oldKeyword];
        email.keywords[newKeyword] = true;
        migrated++;
      }
    }
    return { migrated, refused: 0 };
  }

  async deleteEmail(emailId: string): Promise<void> {
    this.data.emails = this.data.emails.filter(e => e.id !== emailId);
    this.host.recalcMailboxCounts();
  }

  async moveToTrash(emailId: string, trashMailboxId: string, _accountId?: string, markAsRead?: boolean): Promise<void> {
    const email = this.data.emails.find(e => e.id === emailId);
    if (!email) return;
    email.mailboxIds = { [trashMailboxId]: true };
    if (markAsRead) email.keywords.$seen = true;
    this.host.recalcMailboxCounts();
  }

  async batchDeleteEmails(emailIds: string[], _accountId?: string): Promise<void> {
    const idSet = new Set(emailIds);
    this.data.emails = this.data.emails.filter(e => !idSet.has(e.id));
    this.host.recalcMailboxCounts();
  }

  async batchMoveEmails(emailIds: string[], toMailboxId: string, _accountId?: string, markAsRead?: boolean): Promise<void> {
    for (const id of emailIds) {
      const email = this.data.emails.find(e => e.id === id);
      if (email) {
        email.mailboxIds = { [toMailboxId]: true };
        if (markAsRead) email.keywords.$seen = true;
      }
    }
    this.host.recalcMailboxCounts();
  }

  async batchArchiveEmails(
    emails: Array<{ id: string; receivedAt: string }>,
    archiveMailboxId: string,
    mode: 'single' | 'year' | 'month',
    _existingMailboxes: Mailbox[],
    _accountId?: string,
  ): Promise<void> {
    if (emails.length === 0) return;
    if (mode === 'single') {
      await this.host.api.batchMoveEmails(emails.map(e => e.id), archiveMailboxId);
      return;
    }
    for (const { id, receivedAt } of emails) {
      const email = this.data.emails.find(e => e.id === id);
      if (!email) continue;
      const d = new Date(receivedAt);
      const year = d.getFullYear().toString();
      const month = (d.getMonth() + 1).toString().padStart(2, '0');
      let yearBox = this.data.mailboxes.find(m => m.name === year && m.parentId === archiveMailboxId);
      if (!yearBox) yearBox = await this.host.api.createMailbox(year, archiveMailboxId);
      let destId = yearBox.id;
      if (mode === 'month') {
        let monthBox = this.data.mailboxes.find(m => m.name === month && m.parentId === yearBox!.id);
        if (!monthBox) monthBox = await this.host.api.createMailbox(month, yearBox.id);
        destId = monthBox.id;
      }
      email.mailboxIds = { [destId]: true };
    }
    this.host.recalcMailboxCounts();
  }

  async moveEmail(emailId: string, toMailboxId: string): Promise<void> {
    const email = this.data.emails.find(e => e.id === emailId);
    if (email) email.mailboxIds = { [toMailboxId]: true };
    this.host.recalcMailboxCounts();
  }

  async addEmailToMailbox(emailId: string, mailboxId: string): Promise<void> {
    const email = this.data.emails.find(e => e.id === emailId);
    if (email) email.mailboxIds = { ...email.mailboxIds, [mailboxId]: true };
    this.host.recalcMailboxCounts();
  }

  async removeEmailsFromMailbox(emailIds: string[], mailboxId: string): Promise<void> {
    for (const email of this.data.emails) {
      if (!emailIds.includes(email.id) || !email.mailboxIds[mailboxId]) continue;
      // A message has to stay in at least one mailbox.
      if (Object.keys(email.mailboxIds).filter(id => email.mailboxIds[id]).length < 2) continue;
      const { [mailboxId]: _removed, ...rest } = email.mailboxIds;
      email.mailboxIds = rest;
    }
    this.host.recalcMailboxCounts();
  }

  async restoreEmails(emails: Array<{ id: string; mailboxIds: Record<string, boolean>; seen?: boolean; spam?: Record<string, boolean> }>): Promise<void> {
    for (const { id, mailboxIds, seen, spam } of emails) {
      const email = this.data.emails.find(e => e.id === id);
      if (!email) continue;
      email.mailboxIds = { ...mailboxIds };
      if (seen !== undefined) {
        if (seen) email.keywords.$seen = true;
        else delete email.keywords.$seen;
      }
      for (const [keyword, on] of Object.entries(spam ?? {})) {
        if (on) email.keywords[keyword] = true;
        else delete email.keywords[keyword];
      }
    }
    this.host.recalcMailboxCounts();
  }

  async emptyMailbox(mailboxId: string, _accountId?: string, options?: { keepOtherFolders?: boolean }): Promise<number> {
    const keepOther = options?.keepOtherFolders !== false;
    let removed = 0;
    this.data.emails = this.data.emails.filter(e => {
      if (!e.mailboxIds[mailboxId]) return true;
      removed++;
      const otherMailboxes = keepOther && Object.entries(e.mailboxIds).some(([id, on]) => on === true && id !== mailboxId);
      if (otherMailboxes) {
        const next = { ...e.mailboxIds };
        delete next[mailboxId];
        e.mailboxIds = next;
        return true;
      }
      return false;
    });
    this.host.recalcMailboxCounts();
    return removed;
  }

  async moveMailboxContents(
    fromMailboxId: string,
    toMailboxId: string,
    _accountId?: string,
    markAsRead?: boolean,
    options?: { keepOtherFolders?: boolean },
  ): Promise<number> {
    const keepOther = options?.keepOtherFolders !== false;
    let moved = 0;
    for (const email of this.data.emails) {
      if (!email.mailboxIds[fromMailboxId]) continue;
      const otherMailboxes = keepOther && Object.entries(email.mailboxIds).some(([id, on]) => on === true && id !== fromMailboxId);
      if (otherMailboxes) {
        const next = { ...email.mailboxIds };
        delete next[fromMailboxId];
        email.mailboxIds = next;
      } else {
        email.mailboxIds = { [toMailboxId]: true };
        if (markAsRead) email.keywords.$seen = true;
      }
      moved++;
    }
    this.host.recalcMailboxCounts();
    return moved;
  }

  async markMailboxAsRead(mailboxId: string): Promise<number> {
    let count = 0;
    for (const email of this.data.emails) {
      if (email.mailboxIds[mailboxId] && email.keywords.$seen !== true) {
        email.keywords.$seen = true;
        count++;
      }
    }
    this.host.recalcMailboxCounts();
    return count;
  }

  async markAllAsRead(excludeMailboxIds: string[] = []): Promise<number> {
    const excluded = new Set(excludeMailboxIds);
    let count = 0;
    for (const email of this.data.emails) {
      if (email.keywords.$seen === true) continue;
      const mbIds = Object.keys(email.mailboxIds);
      const onlyInExcluded = mbIds.length > 0 && mbIds.every(id => excluded.has(id));
      if (onlyInExcluded) continue;
      email.keywords.$seen = true;
      count++;
    }
    this.host.recalcMailboxCounts();
    return count;
  }

  async markAsSpam(emailId: string, _accountId?: string, markAsRead?: boolean): Promise<void> {
    const email = this.data.emails.find(e => e.id === emailId);
    const junkMb = this.data.mailboxes.find(m => m.role === 'junk');
    if (email && junkMb) {
      email.mailboxIds = { [junkMb.id]: true };
      email.keywords.$junk = true;
      delete email.keywords.$notjunk;
      if (markAsRead) email.keywords.$seen = true;
    }
    this.host.recalcMailboxCounts();
  }

  async undoSpam(emailId: string, originalMailboxId: string): Promise<void> {
    const email = this.data.emails.find(e => e.id === emailId);
    if (email) {
      email.mailboxIds = { [originalMailboxId]: true };
      delete email.keywords.$junk;
      email.keywords.$notjunk = true;
    }
    this.host.recalcMailboxCounts();
  }
}
