/**
 * Sending identities and the vacation response in the Bulwark layer.
 */
import { throwIfSignatureRefused } from './signature-error';
import type { Identity, EmailAddress, VacationResponse } from "./types";
import { sanitizeDisplayName } from "@/lib/rfc5322-mailbox";
import type { ClientHost } from "./client-host";
import * as identities from "./core/identities";
import { jmapErrorType } from "./core/errors";


/** Refusals that stay the same however often the server is asked: this login has no identities. */
const HAS_NONE = new Set(['forbidden', 'unknownMethod', 'accountNotFound', 'accountNotSupportedByMethod']);

export class IdentitySteps {
  constructor(private readonly c: ClientHost) {}

  /**
   * Reads a failure as no identities, unless `failures` asks for the error: of a request that got no
   * answer, or of a server that couldn't give one now (serverUnavailable, serverFail). A server that
   * refuses the call for good has none to give either way.
   */
  async getIdentities(options?: { background?: boolean; failures?: 'throw' }): Promise<Identity[]> {
    try {
      const transport = options?.background ? this.c.backgroundTransport : this.c.transport;
      const result = await identities.getIdentities(transport, this.c.accountId, { onError: 'fail', what: 'Identity/get' });
      // Stalwart may send an identity's name in RFC 5322 mailbox form,
      // "Name <addr>"; re-sent as from.name it doubles the address.
      return (result.list || []).map((id) => ({ ...id, name: sanitizeDisplayName(id.name) }));
    } catch (error) {
      if (options?.failures === 'throw' && !HAS_NONE.has(jmapErrorType(error) ?? '')) throw error;
      console.error('Failed to get identities:', error);
      return [];
    }
  }
  async createIdentity(
    name: string,
    email: string,
    replyTo?: EmailAddress[] | null,
    bcc?: EmailAddress[] | null,
    textSignature?: string | null,
    htmlSignature?: string | null
  ): Promise<Identity> {
    // The signatures are String (default ""), so null is not a valid value in
    // a create. Leave blank ones out and let the server apply the default.
    // replyTo and bcc are nullable, so null is fine there.
    const create: Record<string, unknown> = { name, email, replyTo, bcc };
    if (textSignature != null) create.textSignature = textSignature;
    if (htmlSignature != null) create.htmlSignature = htmlSignature;

    const unexpected = "Failed to create identity: Server response was unexpected. Check server logs.";
    const result = await identities.setIdentities(this.c.transport, this.c.accountId, { create: { "new-identity": create } }, { onError: 'throw', message: unexpected });
    if (result.notCreated?.["new-identity"]) {
      const error = result.notCreated["new-identity"];
      throwIfSignatureRefused(error);
      if (error.type === "forbidden") {
        throw new Error("You are not authorized to send from this email address");
      }
      throw new Error(error.description || "Failed to create identity");
    }

    const createdId = result.created?.["new-identity"]?.id;
    if (createdId) {
      const all = await this.getIdentities();
      const identity = all.find(i => i.id === createdId);
      if (identity) return identity;
    }
    throw new Error(unexpected);
  }
  async updateIdentity(
    identityId: string,
    updates: {
      name?: string | null;
      replyTo?: EmailAddress[] | null;
      bcc?: EmailAddress[] | null;
      textSignature?: string | null;
      htmlSignature?: string | null;
    }
  ): Promise<void> {
    const result = await identities.setIdentities(this.c.transport, this.c.accountId, { update: { [identityId]: updates } }, {
      onError: 'throw', message: "Failed to update identity: Server response was unexpected. Check server logs.",
    });
    if (result.notUpdated?.[identityId]) {
      const error = result.notUpdated[identityId];
      throwIfSignatureRefused(error);
      if (error.type === "notFound") {
        throw new Error("Identity not found (may have been deleted)");
      }
      if (error.type === "forbidden") {
        throw new Error("You are not authorized to modify this identity");
      }
      throw new Error(error.description || "Failed to update identity");
    }
  }
  async deleteIdentity(identityId: string): Promise<void> {
    const result = await identities.setIdentities(this.c.transport, this.c.accountId, { destroy: [identityId] }, {
      onError: 'throw', message: "Failed to delete identity: Server response was unexpected. Check server logs.",
    });
    if (result.notDestroyed?.[identityId]) {
      const error = result.notDestroyed[identityId];
      if (error.type === "forbidden") {
        throw new Error("This identity cannot be deleted");
      }
      if (error.type === "notFound") {
        throw new Error("Identity not found (may already be deleted)");
      }
      throw new Error(error.description || "Failed to delete identity");
    }
  }
  async getVacationResponse(accountId?: string, options?: { background?: boolean }): Promise<VacationResponse> {
    const transport = options?.background ? this.c.backgroundTransport : this.c.transport;
    const result = await identities.getVacationResponse(transport, accountId || this.c.accountId, {
      onError: 'throw', message: "Failed to fetch vacation response: unexpected server response",
    });
    const list = result.list || [];
    return list.length > 0 ? list[0] : { ...identities.VACATION_RESPONSE_UNSET };
  }
  async setVacationResponse(updates: Partial<VacationResponse>, accountId?: string): Promise<void> {
    const result = await identities.setVacationResponse(this.c.transport, accountId || this.c.accountId, updates, {
      onError: 'throw', message: "Failed to update vacation response",
    });
    if (result.notUpdated?.["singleton"]) {
      const error = result.notUpdated["singleton"];
      throw new Error(error.description || "Failed to update vacation response");
    }
  }
}
