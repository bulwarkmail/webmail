import { ACCOUNT_ID, MAX_OBJECTS_IN_GET, MAX_OBJECTS_IN_SET, nextState, type MethodArgs, type MethodHandler, type MethodResult } from './protocol';
import { mailMethods } from './mail';
import { identityMethods } from './identities';
import { contactMethods } from './contacts';
import { calendarMethods } from './calendars';
import { sieveMethods } from './sieve';
import { pushMethods } from './push';
import { fileMethods } from './files';

function handleCoreEcho(args: MethodArgs, callId: string): MethodResult {
  return ['Core/echo', args, callId];
}

function handleQuotaGet(_args: MethodArgs, callId: string): MethodResult {
  // mirroring Stalwart: resourceType "octets", scope "account"
  return ['Quota/get', { accountId: ACCOUNT_ID, state: nextState(), list: [{ id: 'quota-1', resourceType: 'octets', scope: 'account', types: ['Email', 'SieveScript'], used: 52428800, hardLimit: 1073741824 }], notFound: [] }, callId];
}

// Catch-all for unknown methods
function handleUnknown(method: string, _args: MethodArgs, callId: string): MethodResult {
  return ['error', { type: 'unknownMethod', description: `Mock server does not implement ${method}` }, callId];
}

const METHOD_HANDLERS: Record<string, MethodHandler> = {
  'Core/echo': handleCoreEcho,
  'Quota/get': handleQuotaGet,
  ...mailMethods,
  ...identityMethods,
  ...sieveMethods,
  ...contactMethods,
  ...calendarMethods,
  ...pushMethods,
  ...fileMethods,
};

// ---------------------------------------------------------------------------
// Resolve back-references between method calls
// ---------------------------------------------------------------------------

/** A JSON pointer with "*" wildcard steps, as JMAP result references use. */
function resolvePointer(value: unknown, path: string): unknown {
  const steps = path.replace(/^\//, '').split('/').filter((step) => step.length > 0);
  let current: unknown[] = [value];
  for (const step of steps) {
    const next: unknown[] = [];
    for (const item of current) {
      if (step === '*') {
        if (Array.isArray(item)) next.push(...item);
      } else if (item && typeof item === 'object') {
        next.push((item as Record<string, unknown>)[step]);
      }
    }
    current = next;
  }
  return steps.includes('*') ? current : current[0];
}

function resolveBackReferences(
  methodCalls: Array<[string, MethodArgs, string]>,
  responses: MethodResult[],
): Array<[string, MethodArgs, string]> {
  return methodCalls.map((call) => {
    const [method, args, callId] = call;
    const resolved = { ...args };

    // Every "#name" argument is a back-reference (RFC 8620 §3.7): the value at
    // `path` in an earlier response replaces it under the plain name, where a
    // "*" step collects across an array (e.g. /list/*/threadId).
    for (const key of Object.keys(resolved)) {
      if (!key.startsWith('#')) continue;
      const ref = resolved[key] as { resultOf: string; name: string; path: string };
      const refResponse = responses.find((r) => r[2] === ref.resultOf && r[0] === ref.name);
      if (refResponse) {
        resolved[key.slice(1)] = resolvePointer(refResponse[1], ref.path);
      }
      delete resolved[key];
    }

    return [method, resolved, callId] as [string, MethodArgs, string];
  });
}

// ---------------------------------------------------------------------------
// Request limits
// ---------------------------------------------------------------------------


/** Objects a /set call touches, across all three of its maps (RFC 8620 §5.3). */
function setObjectCount(args: MethodArgs): number {
  const size = (value: unknown) => (Array.isArray(value) ? value.length : Object.keys(value || {}).length);
  return size(args.create) + size(args.update) + size(args.destroy);
}

/** The method-level error a server returns for an over-sized /get or /set. */
function tooLargeFor(method: string, args: MethodArgs, callId: string): MethodResult | null {
  if (method.endsWith('/get') && Array.isArray(args.ids) && args.ids.length > MAX_OBJECTS_IN_GET) {
    return ['error', { type: 'requestTooLarge', description: `More than ${MAX_OBJECTS_IN_GET} ids in ${method}` }, callId];
  }
  if (method.endsWith('/set') && setObjectCount(args) > MAX_OBJECTS_IN_SET) {
    return ['error', { type: 'requestTooLarge', description: `More than ${MAX_OBJECTS_IN_SET} objects in ${method}` }, callId];
  }
  return null;
}

/** Answers a request's method calls in order, each able to refer to the ones before. */
export async function answerMethodCalls(methodCalls: Array<[string, MethodArgs, string]>): Promise<MethodResult[]> {
  const responses: MethodResult[] = [];

  // Process method calls sequentially (to support back-references)
  const resolved = resolveBackReferences(methodCalls, responses);
  for (let i = 0; i < methodCalls.length; i++) {
    const [method, , callId] = methodCalls[i];
    // Use resolved args if available, otherwise original
    const args = i < resolved.length ? resolved[i][1] : methodCalls[i][1];

    const tooLarge = tooLargeFor(method, args, callId);
    const handler = Object.hasOwn(METHOD_HANDLERS, method) ? METHOD_HANDLERS[method] : undefined;
    if (tooLarge) {
      responses.push(tooLarge);
    } else if (handler) {
      const result = await handler(args, callId);
      responses.push(result);
    } else {
      responses.push(handleUnknown(method, args, callId));
    }

    // Re-resolve remaining calls with new responses
    if (i < methodCalls.length - 1) {
      const remaining = methodCalls.slice(i + 1);
      const reResolved = resolveBackReferences(remaining, responses);
      for (let j = 0; j < reResolved.length; j++) {
        resolved[i + 1 + j] = reResolved[j];
      }
    }
  }

  return responses;
}
