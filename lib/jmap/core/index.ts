/**
 * The public surface of the JMAP core, as a package would export it. The app
 * imports the modules directly; this file only names what is public, so the
 * rest (download-name, request-limits, the push budget's holder, the replay
 * and quirk helpers) stays internal.
 */

// The client: session, auth, requests, push and blobs, with the app's hooks.
export { JmapCore } from './client';
export type { JmapCoreHooks, PageLifecycle } from './session';
export type { JmapTransport, RequestOptions, SessionLimits } from './transport';
export { type InterceptedClient, type JmapInterceptor, type RequestPlan, type UploadedBlob, isNetworkFailure, OfflineUnavailableError } from './interceptor';
export { DEFAULT_SERVER_QUIRKS, type ServerQuirks } from './server-quirks';
export { PushStreamBudget } from './push-budget';

// The wire: capabilities, requests and push objects.
export {
  CORE_CAPABILITY, MAIL_CAPABILITY, SUBMISSION_CAPABILITY, VACATION_CAPABILITY, SIEVE_CAPABILITY,
  CONTACTS_CAPABILITY, CALENDARS_CAPABILITY, PRINCIPALS_CAPABILITY, PRINCIPALS_OWNER_CAPABILITY,
  FILENODE_CAPABILITY, MAIL_SHARE_CAPABILITY, usingCapabilities,
  type JmapSession, type JmapAccount, type JmapMethodCall, type JmapMethodResponse, type JmapResponse, type JmapResult,
  type StateChange, type AccountStates,
} from './protocol';

// Reading answers: the error policy, typed results and the standard methods.
export {
  answerAt, answerFor, resultOf, methodErrorOf, methodErrorMessage, requireResult, methodResult,
  assertQuerySucceeded, assertSetSucceeded, expectResult,
  type ErrorPolicy, type GetResult, type QueryResult, type SetResult, type ChangesResult,
} from './calls';
export { call, invoke, sendBatch, type BatchResponse, type Call, type Method, type SetMethod, type ResultOf } from './batch';
export { getObjects, queryObjects, setObjects, changesOf } from './methods';
export {
  jmapError, jmapSetError, isJmapSetError, jmapErrorType, jmapErrorProperties, jmapErrorFailedIds,
  RateLimitError, AccountUnavailableError, CredentialsRefusedError, RequestTimeoutError,
  type JmapError, type JmapErrorInfo,
} from './errors';
export { retryAfterMs, uploadRefusedError, uploadRateLimit, retryAfterMinutes, type UploadError } from './upload-errors';
export { confirmDismissal, type JmapShareNotification } from './notifications';
export { BLOB_CAPABILITY, type BlobBatch } from './blobs';

// The typed calls and RFC objects, one namespace per data type.
export * as mail from './mail';
export * as submission from './submission';
export * as identities from './identities';
export * as calendars from './calendars';
export * as contacts from './contacts';
export * as files from './files';
export * as principals from './principals';
export * as sieve from './sieve';
export * as quota from './quota';
export * as pushSubscriptions from './push-subscriptions';
