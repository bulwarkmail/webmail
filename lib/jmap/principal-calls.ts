/**
 * Principals in the Bulwark layer: the directory listing, lookups by
 * address, account owners, and free/busy availability.
 */
import type { BusyPeriod, Principal, PrincipalAvailability, PrincipalListing } from "./types";
import { jmapError, type JmapErrorInfo } from "./core/errors";
import { PrincipalsRequestError } from "./principals-error";
import type { ClientHost } from "./client-host";
import * as principals from "./core/principals";


// How Stalwart 1.0 words its refusal of Principal/query while the
// administrator has directory queries off (jmap/src/principal/query.rs). A
// role without the permission gets `forbidden` too, as "You are not
// authorized to perform this action", so only the wording tells the two
// apart; it picks the explanation shown, never what Bulwark does.
const DIRECTORY_QUERIES_OFF = "The administrator has disabled directory queries.";

export class PrincipalSteps {
  constructor(private readonly c: ClientHost) {}

  // ── Sharing (RFC 9670) ──────────────────────────────────────────────────────

  /**
   * List all principals visible to the user (RFC 9670), and how complete the
   * list is; callers filter client-side. Paged by maxObjectsInGet: an
   * unbounded query hands every id to the chained Principal/get, which the
   * server refuses with `requestTooLarge` once the directory holds more than
   * that (500).
   *
   * Stalwart 1.0 refuses Principal/query with `forbidden` unless the
   * administrator allows directory queries, which is off by default; 0.16
   * does the same for a role without the query permission. The chained get
   * then fails with `invalidResultReference`, so only the query's own error
   * says why. The listing is then `restricted` to what Principal/get without
   * ids still returns: on 1.0 the principals the user knows, on 0.16
   * everyone, unless the role may not read principals either.
   */
  async listPrincipals(
    targetAccountId?: string,
    options?: { throwOnError?: boolean; background?: boolean },
  ): Promise<PrincipalListing> {
    if (!this.c.api.supportsPrincipals()) return { principals: [], status: "ok" };
    const accountId = targetAccountId || this.c.accountId;
    const pageSize = this.c.api.getMaxObjectsInGet();
    const MAX_PRINCIPALS = 20000;
    const all: Principal[] = [];
    try {
      for (let position = 0; position < MAX_PRINCIPALS;) {
        const page = await this.#queryPrincipals(accountId, { position, limit: pageSize }, options?.background);
        if (!page.ok) {
          const { error } = page;
          if (options?.throwOnError) throw new PrincipalsRequestError(error?.type ?? null, error?.description);
          if (page.forbidden) {
            return {
              principals: await this.#getKnownPrincipals(accountId, options?.background),
              status: "restricted",
              ...(page.directoryQueriesOff ? { directoryQueriesOff: true } : {}),
            };
          }
          console.error("Failed to fetch principals:", error);
          return { principals: all, status: "error" };
        }
        const { ids, list } = page;
        all.push(...list);
        if (ids.length < pageSize) break;
        position += ids.length;
      }
      return { principals: all, status: "ok" };
    } catch (error) {
      if (options?.throwOnError) {
        throw error instanceof PrincipalsRequestError
          ? error
          : new PrincipalsRequestError(null, error instanceof Error ? error.message : undefined);
      }
      console.error("Failed to fetch principals:", error);
      return { principals: all, status: "error" };
    }
  }
  /**
   * One Principal/query with the matching Principal/get, as listPrincipals
   * and findPrincipalByEmail send it. When the query is refused the chained
   * get fails with `invalidResultReference`, so only the query's own error
   * says why: `forbidden`, and `directoryQueriesOff` when Stalwart 1.0 says
   * the administrator turned directory queries off.
   */
  async #queryPrincipals(
    accountId: string,
    args: { filter?: Record<string, unknown>; position?: number; limit: number },
    background?: boolean,
  ): Promise<
    | { ok: true; ids: string[]; list: Principal[] }
    | { ok: false; forbidden: boolean; directoryQueriesOff: boolean; error: JmapErrorInfo | undefined }
  > {
    const transport = background ? this.c.backgroundTransport : this.c.transport;
    const page = await principals.queryPrincipals(transport, accountId, args);
    if (!page.ok) {
      const { error } = page;
      return { ok: false, forbidden: error?.type === "forbidden", directoryQueriesOff: error?.description === DIRECTORY_QUERIES_OFF, error };
    }
    return { ok: true, ids: page.ids, list: page.list.map((p) => ({ ...p, accountId })) };
  }
  /** The principals of {@link listPrincipals}, without the status. */
  async getPrincipals(targetAccountId?: string, options?: { throwOnError?: boolean; background?: boolean }): Promise<Principal[]> {
    return (await this.listPrincipals(targetAccountId, options)).principals;
  }
  /**
   * Principal/get without ids. When the directory can't be listed, Stalwart
   * 1.0 still returns the principals the user already knows: their own
   * account, their groups and the accounts that shared something with them.
   * Empty when that is refused too.
   */
  async #getKnownPrincipals(accountId: string, background?: boolean): Promise<Principal[]> {
    try {
      const transport = background ? this.c.backgroundTransport : this.c.transport;
      const result = await principals.getPrincipals(transport, accountId, null, principals.PRINCIPAL_PROPERTIES, { onError: 'empty', empty: null });
      return (result?.list ?? []).map((p) => ({ ...p, accountId }));
    } catch (error) {
      console.error("Failed to fetch principals:", error);
      return [];
    }
  }
  // ── Principal/getAvailability (free/busy) ──────────────────────

  /** Whether the server can answer free/busy queries for its principals. */
  supportsAvailability(): boolean {
    return this.c.api.supportsPrincipals() && this.c.api.hasCapability(principals.PRINCIPALS_AVAILABILITY_CAPABILITY);
  }
  /**
   * Whether this user may ask for other people's free/busy. The session
   * advertises free/busy either way, so the answer comes from the user's own
   * principal: Stalwart 1.0 sets `capabilities[calendars].mayGetAvailability`
   * to false while the administrator has directory queries off, and answers
   * every getAvailability with `forbidden` then. 0.16 leaves that object
   * empty, which means go ahead. A `forbidden` answer here (a role without
   * the principal permissions) means no as well; other failures throw.
   */
  async mayGetAvailability(): Promise<boolean> {
    if (!this.supportsAvailability()) return false;
    const principalsCapability = this.c.api.getAccountCapability("urn:ietf:params:jmap:principals") as
      { currentUserPrincipalId?: string | null } | undefined;
    const ownId = principalsCapability?.currentUserPrincipalId || this.c.accountId;
    const outcome = await principals.readPrincipal(this.c.transport, this.c.accountId, ownId, ["id", "capabilities"]);
    if ('refused' in outcome) {
      const error = outcome.refused;
      if (error?.type === "forbidden") return false;
      throw jmapError(error?.description || "Failed to read the user's principal", error);
    }
    const calendars = outcome.principal?.capabilities?.["urn:ietf:params:jmap:calendars"] as { mayGetAvailability?: boolean } | undefined;
    return calendars?.mayGetAvailability !== false;
  }
  /**
   * The principal type ("individual", "group") of each id. Stalwart uses the
   * account id as the principal id, and Principal/get answers for accounts
   * the user can access even with directory queries off. Null when the
   * server has no principals or refuses.
   */
  async getPrincipalTypes(ids: string[]): Promise<Record<string, string> | null> {
    if (!this.c.api.supportsPrincipals() || ids.length === 0) return ids.length === 0 ? {} : null;
    try {
      const result = await principals.getPrincipals(this.c.backgroundTransport, this.c.accountId, ids, ["id", "type"], { onError: 'empty', empty: null });
      if (!result) return null;
      const types: Record<string, string> = {};
      for (const principal of result.list ?? []) {
        if (principal.id && typeof principal.type === "string") types[principal.id] = principal.type;
      }
      return types;
    } catch {
      return null;
    }
  }
  /**
   * The principals behind accounts, by account id: who owns a calendar shared
   * with the user, with their name and address. Principal/get answers for
   * accounts the user can access even with directory queries off. A failed
   * request gives an empty answer, or throws with `throwOnError`: a caller
   * that keeps the answer must not keep a failure as "no owner".
   */
  async getAccountOwners(ids: string[], options?: { throwOnError?: boolean }): Promise<Record<string, Principal>> {
    if (!this.c.api.supportsPrincipals() || ids.length === 0) return {};
    try {
      const result = await principals.getPrincipals(this.c.backgroundTransport, this.c.accountId, ids, principals.PRINCIPAL_PROPERTIES, { onError: 'empty', empty: null });
      if (!result && options?.throwOnError) throw new Error('Principal/get failed');
      const owners: Record<string, Principal> = {};
      for (const principal of result?.list ?? []) {
        if (principal.id) owners[principal.id] = principal;
      }
      return owners;
    } catch (error) {
      if (options?.throwOnError) throw error;
      return {};
    }
  }
  /**
   * The busy periods of a principal between `utcStart` and `utcEnd`
   * (Principal/getAvailability). Event details are never requested: this
   * only tells whether an attendee is free, not what they are doing.
   * A refusal throws with the JMAP error type: `forbidden` when the server
   * won't answer free/busy for this user, `rateLimit` on Stalwart 1.0 after
   * 100 calls a minute.
   */
  async getPrincipalAvailability(principalId: string, utcStart: Date, utcEnd: Date): Promise<BusyPeriod[]> {
    if (!this.supportsAvailability()) return [];
    return principals.getAvailability(this.c.transport, this.c.accountId, principalId, utcStart, utcEnd);
  }
  /**
   * The busy periods of several principals over one window, batched into as
   * few requests as maxCallsInRequest allows: Principal/getAvailability takes
   * a single id. Each principal gets its periods, or the error type its call
   * was refused with. Batching saves round trips only: Stalwart 1.0 counts
   * every call against its limit of 100 a minute. A failed request throws.
   */
  async getPrincipalsAvailability(principalIds: string[], utcStart: Date, utcEnd: Date): Promise<Record<string, PrincipalAvailability>> {
    if (!this.supportsAvailability()) return {};
    return principals.getAvailabilities(this.c.transport, this.c.accountId, principalIds, utcStart, utcEnd);
  }
  /**
   * The principal with this address, through a directory query. `forbidden`
   * when the server refuses queries (Stalwart 1.0 with directory queries off,
   * the default), with `directoryQueriesOff` when that is the reason.
   */
  async findPrincipalByEmail(email: string): Promise<{ principal: Principal | null; status: "ok" | "forbidden" | "error"; directoryQueriesOff?: boolean }> {
    if (!this.c.api.supportsPrincipals()) return { principal: null, status: "error" };
    const wanted = email.trim().toLowerCase();
    try {
      const page = await this.#queryPrincipals(this.c.accountId, { filter: { email: wanted }, limit: 10 });
      if (!page.ok) {
        if (page.forbidden) return { principal: null, status: "forbidden", ...(page.directoryQueriesOff ? { directoryQueriesOff: true } : {}) };
        return { principal: null, status: "error" };
      }
      const principal = page.list.find((p) => p.email?.toLowerCase() === wanted || p.name?.toLowerCase() === wanted) ?? null;
      return { principal, status: "ok" };
    } catch (error) {
      console.error("Failed to look up principal:", error);
      return { principal: null, status: "error" };
    }
  }
}
