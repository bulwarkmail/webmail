import type { KeywordDiscoveryResult } from '@/lib/jmap/client-interface';
import type { Email, EmailPlace, Thread, EmailAddress } from '@/lib/jmap/types';
import { compareEmails, type SortLevel } from '@/lib/message-list-order';
import { DemoDomain } from './demo-domain';
import { stripMessageIdBrackets } from '@/lib/email-threading';

export class DemoMailLists extends DemoDomain {
  // ── Emails ────────────────────────────────────────────────────

  /**
   * Minimal JMAP filter evaluator for demo mode: supports the conditions the
   * message-list category tabs and the folder-less search scopes use
   * (hasKeyword / notKeyword / from / text / header / inMailbox /
   * inMailboxOtherThan and AND / OR / NOT operators). Unknown conditions are
   * ignored.
   */
  #matchesFilter(e: Email, filter: Record<string, unknown>): boolean {
    if (typeof filter.operator === 'string') {
      const conditions = (Array.isArray(filter.conditions) ? filter.conditions : []) as Record<string, unknown>[];
      switch (filter.operator) {
        case 'AND': return conditions.every(c => this.#matchesFilter(e, c));
        case 'OR': return conditions.some(c => this.#matchesFilter(e, c));
        case 'NOT': return !conditions.some(c => this.#matchesFilter(e, c));
        default: return false;
      }
    }
    if (typeof filter.hasKeyword === 'string' && !e.keywords[filter.hasKeyword]) return false;
    if (typeof filter.notKeyword === 'string' && e.keywords[filter.notKeyword]) return false;
    if (typeof filter.from === 'string') {
      const q = filter.from.toLowerCase();
      const match = (e.from || []).some(f =>
        (f.email || '').toLowerCase().includes(q) || (f.name || '').toLowerCase().includes(q));
      if (!match) return false;
    }
    const addressMatch = (list: EmailAddress[] | undefined, q: string) =>
      (list || []).some(a => (a.email || '').toLowerCase().includes(q) || (a.name || '').toLowerCase().includes(q));
    if (typeof filter.to === 'string' && !addressMatch(e.to, filter.to.toLowerCase())) return false;
    if (typeof filter.cc === 'string' && !addressMatch(e.cc, filter.cc.toLowerCase())) return false;
    if (typeof filter.bcc === 'string' && !addressMatch(e.bcc, filter.bcc.toLowerCase())) return false;
    if (typeof filter.subject === 'string' && !(e.subject || '').toLowerCase().includes(filter.subject.toLowerCase())) return false;
    if (typeof filter.hasAttachment === 'boolean' && e.hasAttachment !== filter.hasAttachment) return false;
    if (typeof filter.before === 'string' && e.receivedAt >= filter.before) return false;
    if (typeof filter.after === 'string' && e.receivedAt < filter.after) return false;
    if (typeof filter.text === 'string') {
      const q = filter.text.toLowerCase();
      const bodyText = Object.values(e.bodyValues || {}).map(v => v.value).join(' ');
      const text = [e.subject, e.preview, e.from?.[0]?.name, e.from?.[0]?.email, bodyText].filter(Boolean).join(' ').toLowerCase();
      if (!text.includes(q)) return false;
    }
    if (typeof filter.body === 'string') {
      const q = filter.body.toLowerCase();
      const bodyText = Object.values(e.bodyValues || {}).map(v => v.value).join(' ').toLowerCase();
      if (!bodyText.includes(q)) return false;
    }
    // RFC 8621 4.4.1: [name] tests that the header exists, [name, value] that
    // its value contains the text. Ignoring it would match every message.
    if (Array.isArray(filter.header) && typeof filter.header[0] === 'string') {
      const wanted = filter.header[0].toLowerCase();
      const text = typeof filter.header[1] === 'string' ? filter.header[1].toLowerCase() : null;
      const match = Object.entries(e.headers ?? {}).some(([name, value]) =>
        name.toLowerCase() === wanted
        && (text === null || (Array.isArray(value) ? value : [value]).some(v => String(v).toLowerCase().includes(text))));
      if (!match) return false;
    }
    if (typeof filter.inMailbox === 'string' && !e.mailboxIds[filter.inMailbox]) return false;
    if (Array.isArray(filter.inMailboxOtherThan)) {
      const excluded = new Set(filter.inMailboxOtherThan as string[]);
      if (!Object.keys(e.mailboxIds).some(id => e.mailboxIds[id] && !excluded.has(id))) return false;
    }
    return true;
  }

  /**
   * The mail one JMAP account holds. Shared accounts (the Support mailbox)
   * own the mail in their folders; the primary account owns the rest. The
   * unified views query each account in turn, so a query without this scope
   * would hand the same mail back twice.
   */
  #inAccount(accountId: string | undefined): (e: Email) => boolean {
    const shared = this.data.sharedMailboxes;
    if (accountId && accountId !== this.data.accountId && shared[accountId]) {
      const ids = new Set(shared[accountId].mailboxes.map((m) => m.id));
      return (e) => Object.keys(e.mailboxIds).some((id) => e.mailboxIds[id] && ids.has(id));
    }
    const sharedIds = new Set(Object.values(shared).flatMap((s) => s.mailboxes.map((m) => m.id)));
    return (e) => Object.keys(e.mailboxIds).some((id) => e.mailboxIds[id] && !sharedIds.has(id));
  }

  async getEmails(mailboxId?: string, accountId?: string, limit: number = 50, position: number = 0, hasKeyword?: string, pinnedFirst?: boolean, extraFilter?: Record<string, unknown>, order: SortLevel[] = []): Promise<{ emails: Email[]; hasMore: boolean; total: number }> {
    let filtered = this.data.emails.filter(this.#inAccount(accountId));
    if (mailboxId) {
      filtered = filtered.filter(e => e.mailboxIds[mailboxId]);
    }
    if (hasKeyword) {
      filtered = filtered.filter(e => e.keywords[hasKeyword]);
    }
    if (extraFilter) {
      filtered = filtered.filter(e => this.#matchesFilter(e, extraFilter));
    }
    // Same order the JMAP client asks the server for (pinned first, then the
    // configured list order, then newest first).
    filtered.sort(compareEmails(order, { pinnedFirst }));
    const total = filtered.length;
    const emails = filtered.slice(position, position + limit);
    return { emails, hasMore: position + limit < total, total };
  }

  async getSomeEmails(emailsId: string[], _accountId?: string): Promise<Email[]> {
    if (!emailsId || emailsId.length === 0) {
      return [];
    }
    const filtered = this.data.emails.filter(e => emailsId.includes(e.id));

    filtered.sort((a, b) =>
      new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime()
    );

    return filtered;
  }

  getEmailQuerySortOptions(_accountId?: string): string[] | null {
    // The demo sorts client-side and supports every criterion.
    return null;
  }

  async getEmailsInMailbox(mailboxId: string): Promise<Email[]> {
    return this.data.emails.filter(e => e.mailboxIds[mailboxId]);
  }

  async getSentRecipients(mailboxId: string, accountId?: string, limit: number = 300): Promise<Email[]> {
    return (await this.getEmails(mailboxId, accountId, limit, 0)).emails;
  }

  async getEmail(emailId: string, _accountId?: string, _options?: { throwOnError?: boolean }): Promise<Email | null> {
    // A copy, as a server sends: the app stamps what it opens (a scheduled
    // send's fields), which must not stick to the stored message.
    const email = this.data.emails.find(e => e.id === emailId);
    return email ? structuredClone(email) : null;
  }

  async getEmailHeaders(emailId: string, names: readonly string[], _accountId?: string): Promise<Record<string, string[]> | null> {
    const email = this.data.emails.find(e => e.id === emailId);
    if (!email) return null;
    const headers = (email.headers && !Array.isArray(email.headers) ? email.headers : {}) as Record<string, string | string[]>;
    const out: Record<string, string[]> = {};
    for (const name of names) {
      const key = Object.keys(headers).find(k => k.toLowerCase() === name.toLowerCase());
      if (!key) continue;
      const value = headers[key];
      out[name] = Array.isArray(value) ? [...value] : [value];
    }
    return out;
  }

  async getTagCounts(tagIds: string[], accountId?: string, excludeMailboxIds?: string[]): Promise<Record<string, { total: number; unread: number }>> {
    const result: Record<string, { total: number; unread: number }> = {};
    const exclusion = excludeMailboxIds?.length ? { inMailboxOtherThan: excludeMailboxIds } : null;
    const inAccount = this.#inAccount(accountId);
    for (const tagId of tagIds) {
      const tagged = this.data.emails.filter(e => inAccount(e) && e.keywords[tagId] && (!exclusion || this.#matchesFilter(e, exclusion)));
      result[tagId] = {
        total: tagged.length,
        unread: tagged.filter(e => !e.keywords.$seen).length,
      };
    }
    return result;
  }

  async discoverKeywords(options?: {
    limit?: number;
    onProgress?: (scanned: number, total: number) => void;
    signal?: AbortSignal;
    accountId?: string;
  }): Promise<{ keywords: Record<string, number>; scanned: number; total: number; complete: boolean }> {
    // One account's mail: the Support group's tags are not Nora's own.
    const emails = this.data.emails.filter(this.#inAccount(options?.accountId));
    const total = emails.length;
    const scanned = Math.min(total, Math.max(0, options?.limit ?? total));
    const keywords: Record<string, number> = {};
    for (const email of emails.slice(0, scanned)) {
      for (const [keyword, isSet] of Object.entries(email.keywords || {})) {
        if (isSet) keywords[keyword] = (keywords[keyword] ?? 0) + 1;
      }
    }
    options?.onProgress?.(scanned, total);
    return { keywords, scanned, total, complete: scanned >= total };
  }

  async getKeywords(options?: {
    limit?: number;
    onProgress?: (scanned: number, total: number) => void;
    signal?: AbortSignal;
  }): Promise<KeywordDiscoveryResult> {
    const scan = await this.host.api.discoverKeywords(options);
    return {
      ...scan,
      labels: Object.entries(scan.keywords).map(([id, total]) => ({
        id,
        name: id.startsWith('$label:') ? id.slice('$label:'.length) : id,
        color: null,
        total,
        unread: 0,
        isProviderLabel: false,
        source: 'message' as const,
      })),
    };
  }

  async getCategoryUnreadCounts(mailboxId: string, tabs: Array<{ id: string; filter: Record<string, unknown> | null }>, _accountId?: string): Promise<Record<string, number>> {
    const inBox = this.data.emails.filter(e => e.mailboxIds[mailboxId] && !e.keywords.$seen);
    const result: Record<string, number> = {};
    for (const tab of tabs) {
      result[tab.id] = tab.filter
        ? inBox.filter(e => this.#matchesFilter(e, tab.filter as Record<string, unknown>)).length
        : inBox.length;
    }
    return result;
  }

  async searchEmails(query: string, mailboxId?: string, accountId?: string, limit: number = 50, position: number = 0): Promise<{ emails: Email[]; hasMore: boolean; total: number }> {
    const q = query.toLowerCase();
    let filtered = this.data.emails.filter(this.#inAccount(accountId)).filter(e => {
      const text = [e.subject, e.preview, e.from?.[0]?.name, e.from?.[0]?.email].filter(Boolean).join(' ').toLowerCase();
      return text.includes(q);
    });
    if (mailboxId) filtered = filtered.filter(e => e.mailboxIds[mailboxId]);
    filtered.sort((a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime());
    const total = filtered.length;
    const emails = filtered.slice(position, position + limit);
    return { emails, hasMore: position + limit < total, total };
  }

  async advancedSearchEmails(filter: Record<string, unknown>, accountId?: string, limit: number = 50, position: number = 0): Promise<{ emails: Email[]; hasMore: boolean; total: number }> {
    const filtered = this.data.emails.filter(this.#inAccount(accountId)).filter(e => this.#matchesFilter(e, filter));
    filtered.sort((a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime());
    const total = filtered.length;
    const emails = filtered.slice(position, position + limit);
    return { emails, hasMore: position + limit < total, total };
  }

  #pickEmailFields(email: Email, properties: string[]): Record<string, unknown> {
    const record: Record<string, unknown> = { id: email.id };
    for (const property of properties) {
      const header = /^header:([^:]+)(?::asText)?(:all)?$/.exec(property);
      if (header) {
        const wanted = header[1].toLowerCase();
        const values = Object.entries(email.headers ?? {})
          .filter(([name]) => name.toLowerCase() === wanted)
          .flatMap(([, value]) => (Array.isArray(value) ? value : [value]));
        record[property] = header[2] ? values : (values[0] ?? null);
      } else {
        record[property] = (email as unknown as Record<string, unknown>)[property];
      }
    }
    return record;
  }

  async getEmailFields(emailIds: string[], properties: string[]): Promise<Array<Record<string, unknown>>> {
    const wanted = new Set(emailIds);
    return this.data.emails.filter(e => wanted.has(e.id)).map(e => this.#pickEmailFields(e, properties));
  }

  async getEmailPlace(emailId: string, _folderIds: string[], accountId?: string): Promise<EmailPlace | null> {
    const email = this.data.emails.find((e) => e.id === emailId);
    if (!email) return null;
    const folders = accountId ? this.data.sharedMailboxes[accountId]?.mailboxes ?? this.data.mailboxes : this.data.mailboxes;
    return Object.fromEntries(Object.keys(email.mailboxIds).filter((id) => email.mailboxIds[id])
      .map((id) => [id, folders.find((folder) => folder.id === id)?.role ?? null]));
  }

  async getEmailPlaces(emailIds: string[], folderIds: string[], accountId?: string): Promise<Array<EmailPlace | null>> {
    return Promise.all(emailIds.map((id) => this.getEmailPlace(id, folderIds, accountId)));
  }

  async queryEmailFields(filter: Record<string, unknown>, properties: string[], accountId?: string, limit: number = 10000): Promise<Array<Record<string, unknown>>> {
    const filtered = this.data.emails.filter(this.#inAccount(accountId)).filter(e => this.#matchesFilter(e, filter));
    filtered.sort((a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime());
    return filtered.slice(0, limit).map(e => this.#pickEmailFields(e, properties));
  }

  async searchSentRecipients(query: string, _sentMailboxId: string, _accountId?: string, _limit: number = 60): Promise<Array<{ name: string; email: string }>> {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const byEmail = new Map<string, { name: string; email: string }>();
    for (const email of this.data.emails) {
      for (const r of [...(email.to || []), ...(email.cc || [])]) {
        if (!r.email) continue;
        const key = r.email.toLowerCase();
        if (byEmail.has(key)) continue;
        if (key.includes(q) || (r.name && r.name.toLowerCase().includes(q))) {
          byEmail.set(key, { name: r.name || '', email: r.email });
        }
      }
    }
    return Array.from(byEmail.values());
  }

  // ── Threads ───────────────────────────────────────────────────

  async getThread(threadId: string): Promise<Thread | null> {
    const emails = this.data.emails.filter(e => e.threadId === threadId);
    if (emails.length === 0) return null;
    return { id: threadId, emailIds: emails.map(e => e.id) };
  }

  async getThreads(threadIds: string[]): Promise<Thread[]> {
    return threadIds
      .map(tid => {
        const emails = this.data.emails.filter(e => e.threadId === tid);
        if (emails.length === 0) return null;
        return { id: tid, emailIds: emails.map(e => e.id) };
      })
      .filter((t): t is Thread => t !== null);
  }

  async getThreadEmails(threadId: string): Promise<Email[]> {
    return this.data.emails
      .filter(e => e.threadId === threadId)
      .sort((a, b) => new Date(a.receivedAt).getTime() - new Date(b.receivedAt).getTime());
  }

  async queryResponsesTo(messageId: string): Promise<Email[]> {
    const namesMessage = (ids: string[] | undefined) => (ids ?? []).some((id) => stripMessageIdBrackets(id) === messageId);
    return this.data.emails
      .filter((e) => !e.keywords.$draft && (namesMessage(e.inReplyTo) || namesMessage(e.references)))
      .map((e) => structuredClone(e));
  }
}
