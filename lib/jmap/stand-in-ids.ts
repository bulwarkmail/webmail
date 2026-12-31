/**
 * Stand-in ids: what the local store hands out for an event or a draft created
 * offline.
 *
 * A page can hold one long after the record reached the server: an open dialog,
 * a list not refetched yet, a plugin. So the client swaps them for the real ids
 * on the way to the network, and swaps them back in the answer, because callers
 * look up the outcome under the id they asked about.
 *
 * A real id goes out only to the account its record is in: in another one it can
 * be another record.
 */

import type { JmapMethodCall, JmapResponse } from './core/protocol';

const STAND_IN_PREFIX = 'local-';

export function isStandInId(id: string): boolean {
  return id.startsWith(STAND_IN_PREFIX);
}

export function newStandInId(): string {
  return `${STAND_IN_PREFIX}${crypto.randomUUID()}`;
}

const SET_METHODS = new Set(['CalendarEvent/set', 'Email/set']);
const GET_METHODS = new Set(['CalendarEvent/get', 'Email/get']);

/** What a stand-in became: its id, in the account it is in. */
export interface RealRecord {
  jmap: string;
  id: string;
}

function namedIn([name, args]: JmapMethodCall): string[] {
  if (SET_METHODS.has(name)) return [...Object.keys((args.update ?? {}) as object), ...((args.destroy ?? []) as string[])];
  return GET_METHODS.has(name) ? (args.ids ?? []) as string[] : [];
}

/** The stand-in ids a request names. */
export function standInsIn(calls: readonly JmapMethodCall[]): string[] {
  return [...new Set(calls.flatMap(namedIn).filter(isStandInId))];
}

function renamedKeys<T>(map: Record<string, T>, rename: (id: string) => string): Record<string, T> {
  return Object.fromEntries(Object.entries(map).map(([id, value]) => [rename(id), value]));
}

export interface SwappedCalls<T> {
  calls: T[];
  /** A stand-in is left: one that hasn't reached the server, or a call for another account than its record is in. The server can't answer that. */
  left: boolean;
  /** The answer as if the caller's ids had gone out. The objects in a get's list keep their real id. */
  restore<A extends JmapResponse>(response: A): A;
}

/** The request with every stand-in swapped for its real id, call by call. `own` is the account of a call that names none. */
export function withRealIds<T extends JmapMethodCall>(calls: readonly T[], real: Readonly<Record<string, RealRecord | null>>, own: string): SwappedCalls<T> {
  const back = new Map<string, Map<string, string>>();
  const swapped = calls.map((call) => {
    const [name, args, callId] = call;
    const account = (args.accountId as string | undefined) ?? own;
    const ids = new Map<string, string>();
    for (const id of namedIn(call)) {
      const record = isStandInId(id) ? real[id] : null;
      if (record?.jmap === account) ids.set(id, record.id);
    }
    if (ids.size === 0) return call;
    back.set(callId, new Map([...ids].map(([standIn, id]) => [id, standIn])));
    const rename = (id: string) => ids.get(id) ?? id;
    const next = { ...args };
    if (args.update) next.update = renamedKeys(args.update as Record<string, unknown>, rename);
    if (args.destroy) next.destroy = (args.destroy as string[]).map(rename);
    if (args.ids) next.ids = (args.ids as string[]).map(rename);
    return [name, next, callId] as unknown as T;
  });
  return {
    calls: swapped,
    left: standInsIn(swapped).length > 0,
    restore: (response) => (back.size === 0 ? response : {
      ...response,
      methodResponses: response.methodResponses.map(([name, result, callId]) => {
        const standIns = back.get(callId);
        if (!standIns || (!SET_METHODS.has(name) && !GET_METHODS.has(name))) return [name, result, callId];
        const rename = (id: string) => standIns.get(id) ?? id;
        const next = { ...result };
        for (const key of ['updated', 'notUpdated', 'notDestroyed']) {
          if (next[key]) next[key] = renamedKeys(next[key], rename);
        }
        for (const key of ['destroyed', 'notFound']) {
          if (next[key]) next[key] = next[key].map(rename);
        }
        return [name, next, callId];
      }),
    }),
  };
}
