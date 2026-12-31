import type { Mailbox } from '@/lib/jmap/types';
import { DEFAULT_MAILBOX_RIGHTS } from '@/lib/jmap/types';
import { generateDemoId } from './demo-utils';
import { splitHiddenFolders } from '@/lib/team-mailboxes/hidden-folders';
import { DemoDomain } from './demo-domain';

export class DemoMailboxes extends DemoDomain {
  // ── Mailboxes ─────────────────────────────────────────────────

  async getMailboxes(accountId?: string, options?: { includeHidden?: boolean }): Promise<Mailbox[]> {
    if (accountId && accountId !== this.data.accountId) {
      const all = this.data.sharedMailboxes[accountId]?.mailboxes ?? [];
      return (options?.includeHidden ? all : splitHiddenFolders(all, false).visible).map((mb) => ({ ...mb, accountId, isShared: true }));
    }
    return [...this.data.mailboxes];
  }

  hiddenMailboxIds(accountId?: string): string[] {
    if (!accountId || accountId === this.data.accountId) return [];
    return splitHiddenFolders(this.data.sharedMailboxes[accountId]?.mailboxes ?? [], false).hiddenIds;
  }

  /**
   * Own folders plus the folders of accounts shared with this login, the
   * latter namespaced `<ownerId>:<id>` and tagged `isShared`, as
   * JMAPClient.getAllMailboxes does. Mail keeps the bare ids in mailboxIds;
   * the store queries shared folders by `originalId` + owner `accountId`.
   */
  async getAllMailboxes(): Promise<Mailbox[]> {
    const shared = Object.entries(this.data.sharedMailboxes).flatMap(([accountId, { name, mailboxes }]) =>
      splitHiddenFolders(mailboxes, false).visible.map((mb) => ({
        ...mb,
        id: `${accountId}:${mb.id}`,
        originalId: mb.id,
        parentId: mb.parentId ? `${accountId}:${mb.parentId}` : undefined,
        accountId,
        accountName: name,
        isShared: true,
      })),
    );
    return [...this.data.mailboxes, ...shared];
  }

  async createMailbox(name: string, parentId?: string, _accountId?: string, options?: { role?: string }): Promise<Mailbox> {
    const mb: Mailbox = {
      id: generateDemoId('mailbox'),
      name,
      role: options?.role,
      sortOrder: 100,
      totalEmails: 0,
      unreadEmails: 0,
      totalThreads: 0,
      unreadThreads: 0,
      parentId,
      isSubscribed: true,
      myRights: { ...DEFAULT_MAILBOX_RIGHTS },
      accountId: this.data.accountId,
    };
    this.data.mailboxes.push(mb);
    return mb;
  }

  async updateMailbox(mailboxId: string, changes: { name?: string; parentId?: string | null; role?: string | null; sortOrder?: number; isSubscribed?: boolean }, _accountId?: string): Promise<void> {
    const mb = this.data.mailboxes.find(m => m.id === mailboxId);
    if (mb) Object.assign(mb, changes);
  }

  async updateMailboxes(updates: Record<string, { name?: string; parentId?: string | null; role?: string | null; sortOrder?: number }>, _accountId?: string): Promise<Record<string, string>> {
    const failed: Record<string, string> = {};
    for (const [id, changes] of Object.entries(updates)) {
      const mb = this.data.mailboxes.find(m => m.id === id);
      if (mb) Object.assign(mb, changes);
      else failed[id] = 'notFound';
    }
    return failed;
  }

  async deleteMailbox(mailboxId: string, _accountId?: string): Promise<void> {
    this.data.mailboxes = this.data.mailboxes.filter(m => m.id !== mailboxId);
    // Also remove emails in this mailbox
    this.data.emails = this.data.emails.filter(e => !e.mailboxIds[mailboxId]);
  }
}
