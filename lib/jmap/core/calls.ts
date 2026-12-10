/**
 * Reading a JMAP response. A request only fails as a whole on an HTTP or
 * transport error; each method call is answered on its own, with its result
 * or with `["error", {type, description}]` (RFC 8620 section 3.6.2), and a
 * /set refuses objects one by one in notCreated / notUpdated / notDestroyed.
 *
 * Every caller picks its error policy by the helper it uses:
 * - `resultOf` reads an answer leniently: a method error or a missing answer
 *   is `undefined`, and the caller decides what that means (an empty list,
 *   null, a default).
 * - `requireResult`, `methodResult`, `assertQuerySucceeded` and
 *   `assertSetSucceeded` throw on a method error.
 */
import { jmapError, jmapSetError, type JmapErrorInfo } from './errors';
import type { JmapMethodResponse, JmapResponse, JmapResult } from './protocol';

/** The answer at `index` (calls are answered in the order they were sent). */
export function answerAt(response: JmapResponse | undefined, index = 0): JmapMethodResponse | undefined {
  return response?.methodResponses?.[index];
}

/** The first answer to the call with id `callId`. */
export function answerFor(response: JmapResponse | undefined, callId: string): JmapMethodResponse | undefined {
  return response?.methodResponses?.find((entry) => entry[2] === callId);
}

/** The result of `answer` when it is `method`'s; undefined for a method error or no answer. */
export function resultOf(answer: JmapMethodResponse | undefined, method: string): JmapResult | undefined {
  return answer?.[0] === method ? answer[1] : undefined;
}

/** The method error `answer` carries, or undefined when it is a result. */
export function methodErrorOf(answer: JmapMethodResponse | undefined): (JmapErrorInfo & JmapResult) | undefined {
  return answer?.[0] === 'error' ? answer[1] : undefined;
}

/** The first method error in a response, for an Error message. */
export function methodErrorMessage(response: JmapResponse, fallback: string): string {
  const failed = response.methodResponses?.find(([name]) => name === 'error');
  const detail = failed?.[1] as { type?: string; description?: string } | undefined;
  return detail?.description || detail?.type || fallback;
}

/**
 * The result of the answer at `index` when it is `method`'s. Anything else
 * throws an Error with the first method error's description, or `fallback`.
 */
export function requireResult(response: JmapResponse, method: string, fallback: string, index = 0): JmapResult {
  const result = resultOf(answerAt(response, index), method);
  if (!result) throw new Error(methodErrorMessage(response, fallback));
  return result;
}

/**
 * The answer to call `callId`. A method error throws with its JMAP type: read
 * as an empty list, a refused calendar get or query used to show an empty
 * calendar instead of a failure.
 */
export function methodResult(response: JmapResponse, callId: string, what: string): JmapResult {
  const entry = answerFor(response, callId);
  if (!entry) throw new Error(`${what} failed: no response`);
  const error = methodErrorOf(entry);
  if (error) throw jmapError(`${what} failed: ${error.description || error.type || 'unknown error'}`, error);
  return entry[1];
}

/** Throw on a method error of the query that a request starts with. */
export function assertQuerySucceeded(response: JmapResponse, what: string): void {
  const error = methodErrorOf(answerAt(response));
  if (error) throw jmapError(`${what} failed: ${error.description || error.type || 'unknown error'}`, error);
}

/**
 * Throw unless every /set in `response` did what it was asked: a method-level
 * error (`["error", ...]`) or any entry in notCreated / notUpdated /
 * notDestroyed fails it. An HTTP 200 says nothing about the objects, and
 * without this check a refused write (no permission, a stale id) was shown
 * as done.
 */
export function assertSetSucceeded(response: JmapResponse, fallback: string): void {
  for (const [name, result] of response.methodResponses ?? []) {
    if (name === 'error') {
      throw jmapError(result?.description || result?.type || fallback, result);
    }
    for (const key of ['notCreated', 'notUpdated', 'notDestroyed'] as const) {
      const failures = result?.[key] as Record<string, JmapErrorInfo> | null | undefined;
      const first = failures ? Object.values(failures)[0] : undefined;
      if (first) throw jmapSetError(first.description || first.type || fallback, first);
    }
  }
}
