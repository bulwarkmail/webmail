/** Calls that can be sent alone or composed into one JMAP request.
 * A batch preserves call ids, back-references and implicit responses. In
 * particular EmailSubmission/set can also answer with an Email/set.
 */
import type { InvitationTakeOver, JmapCalendar, JmapCalendarEvent, JmapCalendarEventNotification, JmapCalendarParticipantIdentity } from './calendars';
import type { JmapAddressBook } from './contacts';
import type { JmapFileNode } from './files';
import type { SieveScript } from './sieve';
import type { JmapShareNotification } from './notifications';
import type { JmapQuota } from './quota';
import type { JmapIdentity } from './identities';
import type { JmapEmail, JmapMailbox, JmapThread, ParseResult } from './mail';
import type { JmapEmailSubmission } from './submission';
import type { JmapErrorInfo } from './errors';
import type { JmapTransport, RequestOptions } from './transport';
import { expectResult, type ErrorPolicy, type GetResult, type QueryResult, type SetResult } from './calls';

interface Objects {
  AddressBook: JmapAddressBook;
  Blob: { id: string; size?: number; 'data:asBase64'?: string };
  SieveScript: SieveScript;
  Calendar: JmapCalendar;
  CalendarEvent: JmapCalendarEvent;
  CalendarEventNotification: JmapCalendarEventNotification;
  Email: JmapEmail;
  EmailSubmission: JmapEmailSubmission;
  FileNode: JmapFileNode;
  Identity: JmapIdentity;
  Keyword: { id: string; name: string; color?: string | null; total?: number; unread?: number };
  Mailbox: JmapMailbox;
  ParticipantIdentity: JmapCalendarParticipantIdentity;
  Quota: JmapQuota;
  SearchSnippet: { emailId: string; subject: string | null; preview: string | null };
  ShareNotification: JmapShareNotification;
  Thread: JmapThread;
  'x:AccountSettings': { id: string; encryptionAtRest?: { '@type'?: string; encryptOnAppend?: boolean } };
  'x:ArchivedItem': { id: string };
}

interface SpecialResults {
  'Blob/copy': { copied: Record<string, string> | null; notCopied: Record<string, JmapErrorInfo> | null };
  'CalendarEvent/parse': ParseResult<JmapCalendarEvent | JmapCalendarEvent[]>;
  'CalendarEvent/takeOver': { outcome?: InvitationTakeOver };
  'Core/echo': Record<string, unknown>;
  'Email/copy': SetResult<JmapEmail>;
  'Email/import': SetResult<JmapEmail>;
}

export type SetMethod = `${Exclude<keyof Objects, 'Blob' | 'Thread' | 'SearchSnippet' | 'Keyword' | 'Quota'>}/set`;
export type Method = `${keyof Objects}/get` | `${'Email' | 'CalendarEvent' | 'CalendarEventNotification' | 'EmailSubmission' | 'ShareNotification' | 'Mailbox' | 'FileNode' | 'x:ArchivedItem'}/query` | SetMethod | keyof SpecialResults;

export type ResultOf<M extends Method> =
  M extends keyof SpecialResults ? SpecialResults[M] :
  M extends `${infer K extends keyof Objects}/get` ? GetResult<Objects[K] & Record<string, unknown>> :
  M extends `${infer K extends keyof Objects}/set` ? SetResult<Objects[K]> :
  QueryResult;

// Domain extensions (e.g. onSuccessUpdateEmail) may accompany standard arguments.
type Args<M extends Method> = Record<string, unknown> & { accountId?: string } & (
  M extends `${string}/get` ? { ids?: readonly string[] | null; properties?: readonly string[] } :
  M extends `${string}/query` ? { limit?: number; position?: number; calculateTotal?: boolean } :
  M extends SetMethod ? { destroy?: readonly string[]; update?: Record<string, unknown>; create?: Record<string, unknown> } :
  M extends 'Blob/copy' ? { fromAccountId: string; accountId: string; blobIds: string[] } :
  M extends 'Email/import' ? { emails: Record<string, unknown> } :
  M extends 'Email/copy' ? { fromAccountId: string; create: Record<string, unknown> } :
  Record<string, unknown>
);

export type Call<M extends Method = Method> = [method: M, args: Args<M>, id: string];

export function call<M extends Method>(method: M, args: Args<M>, id = '0'): Call<M> {
  return [method, args, id];
}

type Answer<M extends Method> = M extends Method ? [M, ResultOf<M>, string] : never;
type Implicit<M> = M extends 'EmailSubmission/set' | 'Email/copy' ? 'Email/set' : never;

/** Each answer can be narrowed by method name. Callers can still use
 * successful results when the server refuses one of the methods. */
export interface BatchResponse<M extends Method> {
  methodResponses: Array<Answer<M | Implicit<M>> | ['error', JmapErrorInfo, string]>;
}

type RequestTail = [using?: string[], options?: RequestOptions];

/**
 * Preserve the complete sequence for callers that inspect individual
 * failures, retries or implicit replies. Return the transport promise
 * directly so starting a probe and dispatching a request stay synchronous.
 */
export function sendBatch<M extends Method>(
  transport: JmapTransport, calls: Call<M>[], ...request: RequestTail
): Promise<BatchResponse<M>> {
  return transport.request(calls, ...request) as Promise<BatchResponse<M>>;
}

/** One call, with the method's result and an explicit refusal policy. */
export async function invoke<M extends Method, E = never>(
  transport: JmapTransport, entry: Call<M>, policy: ErrorPolicy<E>, ...request: RequestTail
): Promise<ResultOf<M> | E> {
  const response = await sendBatch(transport, [entry], ...request);
  return expectResult<ResultOf<M> | E>(response, entry[0], policy, 0, entry[2]);
}
