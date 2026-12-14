import type { Identity, EmailAddress, VacationResponse } from '@/lib/jmap/types';
import { generateDemoId } from './demo-utils';
import { DemoDomain } from './demo-domain';

export class DemoIdentities extends DemoDomain {
  // ── Identities ────────────────────────────────────────────────

  async getIdentities(): Promise<Identity[]> { return [...this.data.identities]; }

  async createIdentity(
    name: string, email: string,
    replyTo?: EmailAddress[] | null, bcc?: EmailAddress[] | null,
    textSignature?: string | null, htmlSignature?: string | null,
  ): Promise<Identity> {
    const identity: Identity = {
      id: generateDemoId('identity'), name, email,
      replyTo: replyTo ?? undefined, bcc: bcc ?? undefined,
      htmlSignature: htmlSignature ?? '', textSignature: textSignature ?? '',
      mayDelete: true,
    };
    this.data.identities.push(identity);
    return identity;
  }

  async updateIdentity(identityId: string, updates: { name?: string | null; replyTo?: EmailAddress[] | null; bcc?: EmailAddress[] | null; textSignature?: string | null; htmlSignature?: string | null }): Promise<void> {
    const identity = this.data.identities.find(i => i.id === identityId);
    if (!identity) return;
    if (updates.name !== undefined) identity.name = updates.name ?? '';
    if (updates.replyTo !== undefined) identity.replyTo = updates.replyTo ?? undefined;
    if (updates.bcc !== undefined) identity.bcc = updates.bcc ?? undefined;
    if (updates.textSignature !== undefined) identity.textSignature = updates.textSignature ?? '';
    if (updates.htmlSignature !== undefined) identity.htmlSignature = updates.htmlSignature ?? '';
  }

  async deleteIdentity(identityId: string): Promise<void> {
    this.data.identities = this.data.identities.filter(i => i.id !== identityId);
  }

  // ── Vacation ──────────────────────────────────────────────────

  async getVacationResponse(_accountId?: string): Promise<VacationResponse> { return { ...this.data.vacationResponse }; }

  async setVacationResponse(updates: Partial<VacationResponse>, _accountId?: string): Promise<void> {
    Object.assign(this.data.vacationResponse, updates);
  }
}
