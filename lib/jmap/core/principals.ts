/**
 * Principals (RFC 9670): the people, groups and resources of the directory,
 * and their free/busy time (Principal/getAvailability).
 */
import { answerAt, answerFor, resultOf, type ErrorPolicy, type GetResult } from './calls';
import { jmapError, type JmapErrorInfo } from './errors';
import { getObjects } from './methods';
import { PRINCIPALS_CAPABILITY, usingCapabilities, type JmapMethodCall } from './protocol';
import { batched } from './request-limits';
import type { JmapTransport } from './transport';

export const PRINCIPALS_AVAILABILITY_CAPABILITY = 'urn:ietf:params:jmap:principals:availability';

export interface JmapPrincipal {
  id: string;
  type: 'individual' | 'group' | 'resource' | 'location' | 'other';
  name: string;
  description?: string | null;
  email?: string | null;
  timeZone?: string | null;
  capabilities?: Record<string, unknown>;
}

/** One busy stretch of a principal's calendar. */
export interface JmapBusyPeriod {
  utcStart: string;
  utcEnd: string;
  busyStatus: 'confirmed' | 'tentative' | 'unavailable' | null;
}

// The properties a directory listing reads. 0.16's default list is the same;
// 1.0's adds `capabilities` for every principal and `accounts`, a whole
// account object with every account capability for the user, their groups
// and sharers.
export const PRINCIPAL_PROPERTIES = ["id", "type", "name", "description", "email"] as const;

const PRINCIPALS_USING = usingCapabilities(PRINCIPALS_CAPABILITY);
const AVAILABILITY_USING = [...PRINCIPALS_USING, PRINCIPALS_AVAILABILITY_CAPABILITY];

/** Principal/get of `ids` (null: the principals the server lists without ids). */
export function getPrincipals<E = GetResult<JmapPrincipal>>(
  t: JmapTransport,
  accountId: string,
  ids: string[] | null,
  properties: readonly string[],
  policy: ErrorPolicy<GetResult<JmapPrincipal> | E>,
): Promise<GetResult<JmapPrincipal> | E> {
  return getObjects<JmapPrincipal, E>(t, "Principal", { accountId, ids, properties }, [...PRINCIPALS_USING], policy);
}

/**
 * One Principal/query with the matching Principal/get. A refused query fails
 * the chained get with `invalidResultReference`, so the outcome carries the
 * first method error of the two, which is the query's own.
 */
export async function queryPrincipals(
  t: JmapTransport,
  accountId: string,
  args: { filter?: Record<string, unknown>; position?: number; limit: number },
): Promise<{ ok: true; ids: string[]; list: JmapPrincipal[] } | { ok: false; error: JmapErrorInfo | undefined }> {
  const response = await t.request([
    ["Principal/query", { accountId, ...args }, "0"],
    ["Principal/get", {
      accountId,
      "#ids": { resultOf: "0", name: "Principal/query", path: "/ids" },
      properties: PRINCIPAL_PROPERTIES,
    }, "1"],
  ], [...PRINCIPALS_USING]);
  const responses = response.methodResponses ?? [];
  const queryResp = responses.find((r) => r[0] === "Principal/query");
  const getResp = responses.find((r) => r[0] === "Principal/get");
  if (!queryResp || !getResp) {
    return { ok: false, error: responses.find((r) => r[0] === "error")?.[1] as JmapErrorInfo | undefined };
  }
  return { ok: true, ids: queryResp[1]?.ids ?? [], list: (getResp[1].list || []) as JmapPrincipal[] };
}

/**
 * One principal, or the server's refusal: Principal/get of `id` with
 * `properties`. A missing answer reads as a refusal without detail.
 */
export async function readPrincipal(
  t: JmapTransport,
  accountId: string,
  id: string,
  properties: readonly string[],
): Promise<{ principal: JmapPrincipal | undefined } | { refused: JmapErrorInfo | undefined }> {
  const response = await t.request([
    ["Principal/get", { accountId, ids: [id], properties }, "0"],
  ], [...PRINCIPALS_USING]);
  const result = resultOf(answerAt(response), "Principal/get");
  if (!result) return { refused: answerAt(response)?.[1] as JmapErrorInfo | undefined };
  return { principal: ((result.list ?? []) as JmapPrincipal[]).find((p) => p.id === id) };
}

function availabilityArgs(accountId: string, principalId: string, utcStart: Date, utcEnd: Date): Record<string, unknown> {
  return {
    accountId,
    id: principalId,
    utcStart: utcStart.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    utcEnd: utcEnd.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    showDetails: false,
  };
}

function busyPeriodsOf(result: { list?: unknown } | undefined): JmapBusyPeriod[] {
  const list = (result?.list ?? []) as Array<{ utcStart: string; utcEnd: string; busyStatus?: JmapBusyPeriod['busyStatus'] }>;
  return list.map((p) => ({ utcStart: p.utcStart, utcEnd: p.utcEnd, busyStatus: p.busyStatus ?? null }));
}

/** One principal's busy periods; a refusal throws with its JMAP type. */
export async function getAvailability(t: JmapTransport, accountId: string, principalId: string, utcStart: Date, utcEnd: Date): Promise<JmapBusyPeriod[]> {
  const response = await t.request([
    ["Principal/getAvailability", availabilityArgs(accountId, principalId, utcStart, utcEnd), "0"],
  ], [...AVAILABILITY_USING]);
  const result = resultOf(answerAt(response), "Principal/getAvailability");
  if (!result) {
    const error = answerAt(response)?.[1] as JmapErrorInfo | undefined;
    throw jmapError(error?.description || "Failed to query availability", error);
  }
  return busyPeriodsOf(result);
}

/**
 * Several principals' busy periods, maxCallsInRequest to a request. Each one
 * answers on its own: its periods, or the JMAP error type it was refused with.
 */
export async function getAvailabilities(
  t: JmapTransport,
  accountId: string,
  principalIds: string[],
  utcStart: Date,
  utcEnd: Date,
): Promise<Record<string, { periods: JmapBusyPeriod[] } | { error: string }>> {
  const results: Record<string, { periods: JmapBusyPeriod[] } | { error: string }> = {};
  for (const batch of batched(principalIds, t.limits().maxCallsInRequest)) {
    const response = await t.request(
      batch.map((id, i): JmapMethodCall => ["Principal/getAvailability", availabilityArgs(accountId, id, utcStart, utcEnd), String(i)]),
      [...AVAILABILITY_USING],
    );
    batch.forEach((id, i) => {
      const answer = answerFor(response, String(i));
      const result = resultOf(answer, "Principal/getAvailability");
      results[id] = result ? { periods: busyPeriodsOf(result) } : { error: (answer?.[1] as JmapErrorInfo | undefined)?.type || "serverFail" };
    });
  }
  return results;
}
