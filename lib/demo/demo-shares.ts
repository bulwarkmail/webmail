import type { AddressBookRights, CalendarRights, BusyPeriod, FileNodeRights, MailboxRights, Principal, PrincipalAvailability, PrincipalListing } from '@/lib/jmap/types';
import type { ShareChange, ShareChangeResult, ShareTarget } from '@/lib/jmap/share-batch';
import type { AnyRights, ShareKind } from '@/lib/jmap/share-rights';
import { createDemoPrincipals } from './fixtures/directory';
import { createDemoBusyBlocks } from './fixtures/availability';
import { expandRecurringEvents } from '@/lib/recurrence-expansion';
import { parseDurationSeconds } from '@/lib/calendar-event-normalization';
import { DemoDomain } from './demo-domain';

export class DemoShares extends DemoDomain {
  /** The server's directory: the Meridian Labs cast for the work login, nobody for the personal one. */
  private readonly principals: Principal[] = this.isPersonal ? [] : createDemoPrincipals();

  // ── Directory and sharing (RFC 9670 principals, mail:share) ───
  // The work login's server has a directory (fixtures/directory.ts) and
  // keeps `shareWith` on Nora's folders, calendars, address books and files.
  // The personal login's server has neither.

  supportsPrincipals(): boolean { return !this.isPersonal; }

  async getPrincipals(): Promise<Principal[]> {
    return this.principals.map((p) => ({ ...p }));
  }

  async listPrincipals(): Promise<PrincipalListing> {
    return { principals: await this.host.api.getPrincipals(), status: 'ok' };
  }

  /** "individual" or "group" by id, as Principal/get answers; Support is a group. */
  async getPrincipalTypes(ids: string[]): Promise<Record<string, string> | null> {
    if (!this.host.api.supportsPrincipals()) return ids.length === 0 ? {} : null;
    const wanted = new Set(ids);
    return Object.fromEntries(this.principals.filter((p) => wanted.has(p.id)).map((p) => [p.id, p.type]));
  }

  async findPrincipalByEmail(email: string): Promise<{ principal: Principal | null; status: 'ok' | 'forbidden' | 'error' }> {
    if (!this.host.api.supportsPrincipals()) return { principal: null, status: 'error' };
    const wanted = email.trim().toLowerCase();
    const principal = this.principals.find((p) => p.email?.toLowerCase() === wanted || p.name.toLowerCase() === wanted);
    return { principal: principal ? { ...principal } : null, status: 'ok' };
  }

  supportsMailboxSharing(accountId?: string): boolean {
    return this.host.api.supportsPrincipals() && (!accountId || accountId === this.data.accountId);
  }

  async getMailboxShareWith(mailboxId: string, accountId?: string): Promise<Record<string, MailboxRights> | null> {
    const mailbox = this.#ownShareItem('mailbox', mailboxId, accountId);
    if (!mailbox) throw new Error('Folder not found');
    return mailbox.shareWith ? structuredClone(mailbox.shareWith) as Record<string, MailboxRights> : null;
  }

  async setMailboxShare(mailboxId: string, principalId: string, rights: MailboxRights | null, accountId?: string): Promise<void> {
    this.#setShare('mailbox', mailboxId, principalId, rights, accountId);
  }

  async setCalendarShare(calendarId: string, principalId: string, rights: CalendarRights | null, targetAccountId?: string): Promise<void> {
    this.#setShare('calendar', calendarId, principalId, rights, targetAccountId);
  }

  async setAddressBookShare(addressBookId: string, principalId: string, rights: AddressBookRights | null, targetAccountId?: string): Promise<void> {
    this.#setShare('addressBook', addressBookId, principalId, rights, targetAccountId);
  }

  /** Every folder, calendar and address book of Nora's own account, and the files she shared. */
  async getShareTargets(include: { calendars?: boolean; contacts?: boolean; files?: boolean } = {}): Promise<{ targets: ShareTarget[]; failed: ShareKind[] }> {
    if (!this.host.api.supportsPrincipals()) return { targets: [], failed: [] };
    const accountId = this.data.accountId;
    const grants = (shareWith: Record<string, AnyRights> | null | undefined) => structuredClone(shareWith ?? {});
    const targets: ShareTarget[] = this.data.mailboxes.map((mb) => ({
      kind: 'mailbox', accountId, id: mb.id, name: mb.name, role: mb.role ?? null, parentId: mb.parentId ?? null, shareWith: grants(mb.shareWith),
    }));
    if (include.calendars !== false && this.host.api.supportsCalendars()) {
      for (const cal of this.data.calendars.filter((c) => !c.isShared)) {
        targets.push({ kind: 'calendar', accountId, id: cal.id, name: cal.name, isDefault: cal.isDefault, shareWith: grants(cal.shareWith) });
      }
    }
    if (include.contacts !== false && this.host.api.supportsContacts()) {
      for (const book of this.data.addressBooks.filter((b) => !b.isShared)) {
        targets.push({ kind: 'addressBook', accountId, id: book.id, name: book.name, isDefault: book.isDefault, shareWith: grants(book.shareWith) });
      }
    }
    if (include.files !== false && this.host.api.supportsFiles()) {
      for (const node of this.data.fileNodes.filter((n) => Object.keys(n.shareWith ?? {}).length > 0)) {
        targets.push({ kind: 'file', accountId, id: node.id, name: node.name, parentId: node.parentId ?? null, shareWith: grants(node.shareWith) });
      }
    }
    return { targets, failed: [] };
  }

  /** Grants and revokes, each with a result, as the server's /set answers would give them. */
  async applyShareChanges(changes: ShareChange[]): Promise<ShareChangeResult[]> {
    return changes.map((change) => {
      if (!this.#ownShareItem(change.kind, change.id, change.accountId)) return { change, ok: false, error: 'notFound' };
      this.#setShare(change.kind, change.id, change.principalId, change.rights, change.accountId);
      return { change, ok: true };
    });
  }

  // ── Free/busy (Principal/getAvailability) ─────────────────────

  supportsAvailability(): boolean { return this.host.api.supportsPrincipals(); }
  async mayGetAvailability(): Promise<boolean> { return this.host.api.supportsAvailability(); }

  async getPrincipalAvailability(principalId: string, utcStart: Date, utcEnd: Date): Promise<BusyPeriod[]> {
    const answer = (await this.host.api.getPrincipalsAvailability([principalId], utcStart, utcEnd))[principalId];
    if (!answer || 'error' in answer) throw Object.assign(new Error('Failed to query availability'), { type: answer?.error ?? 'notFound' });
    return answer.periods;
  }

  async getPrincipalsAvailability(principalIds: string[], utcStart: Date, utcEnd: Date): Promise<Record<string, PrincipalAvailability>> {
    const results: Record<string, PrincipalAvailability> = {};
    if (!this.host.api.supportsAvailability()) return results;
    for (const id of principalIds) {
      const principal = this.principals.find((p) => p.id === id);
      results[id] = principal ? { periods: this.#busyPeriods(principal, utcStart, utcEnd) } : { error: 'notFound' };
    }
    return results;
  }

  /**
   * A principal's busy time in the window: the timed events on the demo
   * calendars they take part in (Nora: also those of her own calendars
   * without participants), unless declined or marked free, plus their
   * blocks in fixtures/availability.ts. No details, as with `showDetails: false`.
   */
  #busyPeriods(principal: Principal, utcStart: Date, utcEnd: Date): BusyPeriod[] {
    const email = principal.email?.toLowerCase();
    const isSelf = principal.id === this.data.accountId;
    const counting = new Set(this.data.calendars.filter((c) => c.includeInAvailability !== 'none').map((c) => c.id));
    const periods: BusyPeriod[] = [];
    for (const event of expandRecurringEvents(this.data.calendarEvents, utcStart.toISOString(), utcEnd.toISOString())) {
      if (event.showWithoutTime || event.freeBusyStatus === 'free' || event.status === 'cancelled') continue;
      if (!Object.keys(event.calendarIds).some((id) => counting.has(id))) continue;
      const me = Object.values(event.participants ?? {}).find((p) => p.email?.toLowerCase() === email);
      if (!me && !(isSelf && !event.participants)) continue;
      if (me?.participationStatus === 'declined') continue;
      const start = event.utcStart ?? new Date(event.start).toISOString();
      const end = event.utcEnd ?? new Date(new Date(start).getTime() + (parseDurationSeconds(event.duration) ?? 3600) * 1000).toISOString();
      const tentative = event.status === 'tentative' || me?.participationStatus === 'tentative' || me?.participationStatus === 'needs-action';
      periods.push({ utcStart: start, utcEnd: end, busyStatus: tentative ? 'tentative' : 'confirmed' });
    }
    periods.push(...createDemoBusyBlocks(principal.id));
    return periods
      .filter((p) => new Date(p.utcStart).getTime() < utcEnd.getTime() && new Date(p.utcEnd).getTime() > utcStart.getTime())
      .sort((a, b) => a.utcStart.localeCompare(b.utcStart));
  }

  /** One of Nora's own shareable items, or null (another account's, or unknown). */
  #ownShareItem(kind: ShareKind, id: string, accountId?: string): { shareWith?: Record<string, AnyRights> | null } | null {
    if (!this.host.api.supportsPrincipals() || (accountId && accountId !== this.data.accountId)) return null;
    const own = <T extends { id: string; originalId?: string; isShared?: boolean }>(list: T[]) =>
      list.find((item) => !item.isShared && (item.id === id || item.originalId === id)) ?? null;
    switch (kind) {
      case 'mailbox': return own(this.data.mailboxes);
      case 'calendar': return own(this.data.calendars);
      case 'addressBook': return own(this.data.addressBooks);
      case 'file': return this.data.fileNodes.find((n) => n.id === id) ?? null;
    }
  }

  #setShare(kind: ShareKind, id: string, principalId: string, rights: AnyRights | null, accountId?: string): void {
    const item = this.#ownShareItem(kind, id, accountId);
    if (!item) throw new Error('Not found');
    const next = { ...(item.shareWith ?? {}) };
    if (rights) next[principalId] = { ...rights };
    else delete next[principalId];
    item.shareWith = Object.keys(next).length > 0 ? next : null;
  }

  async setFileNodeShare(fileNodeId: string, principalId: string, rights: FileNodeRights | null, targetAccountId?: string): Promise<void> {
    this.#setShare('file', fileNodeId, principalId, rights, targetAccountId);
  }
}
