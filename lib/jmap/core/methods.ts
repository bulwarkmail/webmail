/**
 * The standard methods of a data type (RFC 8620 section 5) as typed calls
 * over a transport, each with the error policy the caller names: what a
 * refused call or a missing answer turns into.
 */
import { expectResult, type ChangesResult, type ErrorPolicy, type GetResult, type QueryResult, type SetResult } from './calls';
import type { JmapTransport, RequestOptions } from './transport';

/** `Type/get` of `args` (accountId, ids, properties ...). */
export async function getObjects<T, E = GetResult<T>>(
  t: JmapTransport,
  type: string,
  args: Record<string, unknown>,
  using: string[],
  policy: ErrorPolicy<GetResult<T> | E>,
  options?: RequestOptions,
): Promise<GetResult<T> | E> {
  const response = await t.request([[`${type}/get`, args, "0"]], using, options);
  return expectResult(response, `${type}/get`, policy);
}

/** `Type/query` of `args` (accountId, filter, sort, position, limit ...). */
export async function queryObjects<E = QueryResult>(
  t: JmapTransport,
  type: string,
  args: Record<string, unknown>,
  using: string[],
  policy: ErrorPolicy<QueryResult | E>,
  options?: RequestOptions,
): Promise<QueryResult | E> {
  const response = await t.request([[`${type}/query`, args, "0"]], using, options);
  return expectResult(response, `${type}/query`, policy);
}

/**
 * `Type/set` of `args` (accountId, create, update, destroy, and the type's
 * own arguments). Objects the server refuses come back in notCreated,
 * notUpdated and notDestroyed for the caller to read; `policy` covers a
 * refusal of the whole call.
 */
export async function setObjects<T, E = SetResult<T>>(
  t: JmapTransport,
  type: string,
  args: Record<string, unknown>,
  using: string[],
  policy: ErrorPolicy<SetResult<T> | E>,
  options?: RequestOptions,
): Promise<SetResult<T> | E> {
  const response = await t.request([[`${type}/set`, args, "0"]], using, options);
  return expectResult(response, `${type}/set`, policy);
}

/** `Type/changes` of `args` (accountId, sinceState, maxChanges). */
export async function changesOf<E = ChangesResult>(
  t: JmapTransport,
  type: string,
  args: Record<string, unknown>,
  using: string[],
  policy: ErrorPolicy<ChangesResult | E>,
  options?: RequestOptions,
): Promise<ChangesResult | E> {
  const response = await t.request([[`${type}/changes`, args, "0"]], using, options);
  return expectResult(response, `${type}/changes`, policy);
}
