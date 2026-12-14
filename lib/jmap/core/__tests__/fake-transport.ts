/**
 * A transport for core tests: records each request and answers it with
 * whatever the test hands it, so core runs without JMAPClient.
 */
import type { JmapMethodCall, JmapMethodResponse, JmapResponse } from '../protocol';
import type { JmapTransport, RequestOptions, SessionLimits } from '../transport';

export interface SentRequest {
  methodCalls: JmapMethodCall[];
  using: string[] | undefined;
  options: RequestOptions | undefined;
}

export function fakeTransport(answer: (calls: JmapMethodCall[]) => JmapMethodResponse[]) {
  const sent: SentRequest[] = [];
  const limits: SessionLimits = { maxCallsInRequest: 16, maxObjectsInGet: 500, maxObjectsInSet: 500, maxSizeUpload: 50_000_000, maxConcurrentRequests: 4 };
  const transport: JmapTransport = {
    async request(methodCalls, using, options): Promise<JmapResponse> {
      sent.push({ methodCalls, using, options });
      return { methodResponses: answer(methodCalls) };
    },
    upload: async () => new Response('{}'),
    download: async () => new Response(''),
    accountFor: () => 'a1',
    account: () => undefined,
    hasCapability: () => true,
    limits: () => limits,
  };
  return { transport, sent };
}

/** Answers every call with `name` and `result`, under the call's own id. */
export function answering(name: string, result: Record<string, unknown>) {
  return (calls: JmapMethodCall[]): JmapMethodResponse[] => calls.map(([, , id]) => [name, result, id]);
}
