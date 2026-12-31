import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '../jmap/client';
import { REPLACEMENT_REREAD_MS } from '../jmap/submission';
import { RescheduleDroppedError, RescheduleRestoredError } from '../jmap/reschedule-error';
import { NoLongerScheduledError, RecipientsRejectedError, SubmissionQuotaError, prunableSubmissionIds } from '../jmap/email-submission';
import { ScheduleTooLateError } from '../jmap/submission-limits';
import { jmapErrorType } from '../jmap/core/errors';
import { undoDelayUntil } from '../outgoing/undo-delay';
import { skipNetworkRetryPause } from './helpers/network-retry';

skipNetworkRetryPause();

/**
 * Stalwart 1.0 counts every EmailSubmission record of an account against
 * `maxSubmissions` (500 by default) and never purges them, so the client has
 * to destroy the records that can no longer be cancelled. Destroying a
 * pending one would not stop its mail, only make it impossible to cancel.
 *
 * The fake below answers the way Stalwart does:
 * - 1.0 (2663169eb): the create returns {id, sendAt, undoStatus}, pending while
 *   queued; overQuota with Stalwart's description once the limit is reached;
 * - 0.16.10-0.16.16: the create returns undoStatus final, even for a held send;
 * - 0.16.6-0.16.9: the create returns {id} only;
 * - every version: EmailSubmission/get computes pending while the message is
 *   queued, final once it left, canceled once canceled; the query only sees
 *   sendAt from three days back on; destroy removes the record, nothing else.
 */

type Version = '1.0' | '0.16.12' | '0.16.6';
type MethodCall = [string, Record<string, unknown>, string];
type SetError = { type: string; description?: string };

interface FakeSubmission {
  id: string;
  accountId: string;
  emailId: string;
  sendAt?: string;
  canceled: boolean;
  /** Still in the queue: held, or retrying. */
  queued: boolean;
  /** What the RCPT stage answered, per recipient (EmailSubmission deliveryStatus). */
  deliveryStatus?: Record<string, { delivered: string; smtpReply: string; displayed: string }>;
  /** The envelope the submission was created with, when it had one. */
  envelope?: { mailFrom: { email: string }; rcptTo: Array<{ email: string }> };
}

// Stalwart's replies to recipients it refuses at RCPT (live, 0.16.23 and 1.0).
const RELAY_DENIED = '550 5.1.2 Relay not allowed.';
const RATE_LIMITED = '452 4.4.5 Rate limit exceeded, try again later.';

const OVER_QUOTA_DESCRIPTION = 'There are too many email submissions, please delete some before adding a new one.';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function utcDate(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

interface FakeOptions {
  version?: Version;
  /** Stalwart 1.0 `maxSubmissions`; null = unlimited. */
  quota?: number | null;
  /** Answer the query with every record, ignoring filter and window. */
  queryIgnoresFilter?: boolean;
  /** Override the answer to an EmailSubmission/set destroy. */
  destroyAnswer?: (ids: string[], callId: string) => [string, Record<string, unknown>, string] | undefined;
  /** Override the answer to an EmailSubmission/set create (after the quota check). */
  createAnswer?: (creationId: string, create: Record<string, unknown>, accountId: string) => SetError | undefined;
  /** Override the answer to an EmailSubmission/set update. */
  updateAnswer?: (id: string, callId: string) => [string, Record<string, unknown>, string] | undefined;
  /** Refuse Email/set creates with this error (storage quota). */
  emailCreateError?: SetError;
  emptyAccount?: boolean;
  /** Answer a call before the fake does. */
  intercept?: (call: MethodCall) => Array<[string, Record<string, unknown>, string]> | undefined;
  /** The SMTP reply the RCPT stage refuses a recipient with; undefined takes it. */
  refuseRecipient?: (email: string) => string | undefined;
  /**
   * The connection fails on this request with "Failed to fetch": `before` the
   * server saw it, or `after` it ran it and only the answer was lost.
   */
  dropConnection?: (calls: MethodCall[]) => 'before' | 'after' | undefined;
  /**
   * The request is refused before anything runs: `offline` as the client's
   * offline mode does (no request leaves), or an HTTP 429 with this Retry-After.
   */
  refuseRequest?: (calls: MethodCall[]) => 'offline' | { status: 429; retryAfter: string } | undefined;
  /**
   * Encryption at rest with encryptOnAppend: what is imported without $draft
   * is stored encrypted, as a larger message under a blob of its own. A
   * draft, or a message moved to Sent, stays as it is.
   */
  encryptOnAppend?: boolean;
  /** What the account's settings say about it, when not the same: `refused` answers forbidden. */
  uploadSetting?: 'on' | 'refused';
  /** Refuse Email/import with this error. */
  importError?: SetError;
  refuseEmailDestroy?: (id: string) => SetError | undefined;
}

function fakeStalwart(options: FakeOptions = {}) {
  const version = options.version ?? '1.0';
  const submissions = new Map<string, FakeSubmission>();
  const emails = new Map<string, {
    accountId: string;
    mailboxIds: Record<string, boolean>;
    recipients?: string[];
    keywords?: Record<string, boolean>;
    blobId?: string;
    size?: number;
    messageId?: string[];
    threadId?: string;
  }>();
  const goneEmails = new Set<string>();
  const requests: MethodCall[][] = [];
  let next = 1;
  let emailState = 0;

  const newId = (prefix: string) => `${prefix}-${next++}`;

  function computedStatus(s: FakeSubmission): 'pending' | 'final' | 'canceled' {
    if (s.canceled) return 'canceled';
    return s.queued ? 'pending' : 'final';
  }

  function add(record: Partial<FakeSubmission> & { accountId: string }): FakeSubmission {
    const submission: FakeSubmission = {
      id: record.id ?? newId('sub'),
      emailId: record.emailId ?? newId('email'),
      canceled: false,
      queued: false,
      ...record,
    };
    submissions.set(submission.id, submission);
    return submission;
  }

  /** An Email/set update: a mailboxIds replacement and keyword pointers. */
  function patch(id: string, update: Record<string, unknown>) {
    const email = emails.get(id);
    if (!email) return;
    for (const [key, value] of Object.entries(update)) {
      if (key === 'mailboxIds') email.mailboxIds = value as Record<string, boolean>;
      else if (key.startsWith('keywords/')) {
        const keywords = { ...email.keywords };
        if (value === null) delete keywords[key.slice('keywords/'.length)];
        else keywords[key.slice('keywords/'.length)] = value as boolean;
        email.keywords = keywords;
      }
    }
  }

  function matches(s: FakeSubmission, filter: Record<string, unknown> | undefined): boolean {
    if (!filter) return true;
    if (filter.operator === 'OR') return (filter.conditions as Array<Record<string, unknown>>).some((c) => matches(s, c));
    if (filter.operator === 'AND') return (filter.conditions as Array<Record<string, unknown>>).every((c) => matches(s, c));
    if (typeof filter.before === 'string') return !!s.sendAt && Date.parse(s.sendAt) < Date.parse(filter.before);
    if (typeof filter.undoStatus === 'string') return computedStatus(s) === filter.undoStatus;
    return true;
  }

  function handle(call: MethodCall, earlier: Array<[string, Record<string, unknown>, string]>): Array<[string, Record<string, unknown>, string]> {
    const intercepted = options.intercept?.(call);
    if (intercepted) return intercepted;
    const [name, rawArgs, callId] = call;
    const args = { ...rawArgs };
    const ref = args['#ids'] as { resultOf: string; path: string } | undefined;
    if (ref) {
      const source = earlier.find(([, , id]) => id === ref.resultOf);
      if (!source || source[0] === 'error') return [['error', { type: 'invalidResultReference' }, callId]];
      const each = /^\/list\/\*\/(\w+)$/.exec(ref.path)?.[1];
      args.ids = each
        ? [...new Set((source[1].list as Array<Record<string, string | string[]>>).flatMap((item) => item[each]))]
        : source[1][ref.path.replace(/^\//, '')];
    }
    const accountId = args.accountId as string;

    if (name === 'Email/import' || name === 'Email/set') {
      if (args.ifInState && args.ifInState !== String(emailState)) return [['error', { type: 'stateMismatch' }, callId]];
      emailState++;
    }
    if (name === 'Email/query' && args.filter) {
      const { conditions } = args.filter as { conditions: Array<{ hasKeyword: string }> };
      const ids = [...emails].filter(([, email]) => email.accountId === accountId
        && conditions.some(({ hasKeyword }) => email.keywords?.[hasKeyword])).map(([id]) => id);
      return [[name, { accountId, queryState: String(emailState), ids }, callId]];
    }

    switch (name) {
      case 'Mailbox/get':
        return [[name, { accountId, list: [
          { id: 'mb-drafts', name: 'Drafts', role: 'drafts' },
          { id: 'mb-sent', name: 'Sent', role: 'sent' },
        ] }, callId]];
      case 'Identity/get':
        return [[name, { accountId, list: [{ id: 'identity-1', email: 'user@example.com', mayDelete: false }] }, callId]];
      case 'Email/get':
        return [[name, { accountId, state: String(emailState), list: ((args.ids as string[] | undefined) ?? []).filter((id) => !goneEmails.has(id)).map((id) => {
          const stored = emails.get(id);
          return {
            id, threadId: stored?.threadId ?? 'thread-1', mailboxIds: stored?.mailboxIds ?? { 'mb-drafts': true }, keywords: stored?.keywords ?? {},
            to: [{ email: 'bob@example.net' }], subject: 'Subject',
            // The user's own draft, as it was when it was opened.
            ...(id.includes('draft') ? { blobId: `blob-of-${id}`, keywords: { $draft: true } } : {}),
            ...(stored ? { blobId: stored.blobId, size: stored.size, messageId: stored.messageId } : {}),
          };
        }), notFound: ((args.ids as string[] | undefined) ?? []).filter((id) => goneEmails.has(id)) }, callId]];
      case 'x:AccountSettings/get': {
        if (options.uploadSetting === 'refused') return [['error', { type: 'forbidden' }, callId]];
        const on = options.encryptOnAppend || options.uploadSetting === 'on';
        return [[name, { accountId, list: [{ id: 'singleton', encryptionAtRest: on ? { '@type': 'Enabled', publicKey: 'key-1', encryptOnAppend: true } : { '@type': 'Disabled' } }], notFound: [] }, callId]];
      }
      case 'Email/query':
        return [[name, { accountId, ids: options.emptyAccount ? [] : ['email-any'], position: 0 }, callId]];
      case 'Email/import': {
        const created: Record<string, { id: string; blobId: string; threadId: string; size: number }> = {};
        const notCreated: Record<string, SetError> = {};
        for (const [key, value] of Object.entries(args.emails as Record<string, { blobId?: string; mailboxIds: Record<string, boolean>; keywords?: Record<string, boolean> }>)) {
          if (options.importError || !value.blobId) {
            notCreated[key] = options.importError ?? { type: 'blobNotFound' };
            continue;
          }
          const id = newId('imported');
          const source = [...emails.values()].find((email) => email.blobId === value.blobId);
          const messageId = source?.messageId ?? [`${value.blobId}@example.com`];
          const threadId = [...emails.values()].find((email) => email.messageId?.[0] === messageId[0])?.threadId ?? `thread-${id}`;
          const encrypted = options.encryptOnAppend && !value.keywords?.$draft && !value.blobId.startsWith('encrypted-');
          const blobId = encrypted ? `encrypted-${id}` : value.blobId;
          const size = (source?.size ?? 100) + (encrypted ? 900 : 0);
          emails.set(id, { accountId, mailboxIds: value.mailboxIds, keywords: value.keywords, blobId, size, messageId, threadId });
          created[key] = { id, blobId, threadId, size };
        }
        return [[name, {
          accountId,
          newState: String(emailState),
          ...(Object.keys(created).length ? { created } : {}),
          ...(Object.keys(notCreated).length ? { notCreated } : {}),
        }, callId]];
      }
      case 'Email/set': {
        const result: Record<string, unknown> = { accountId };
        if (args.create) {
          const created: Record<string, { id: string; blobId: string; threadId: string; size: number }> = {};
          const notCreated: Record<string, SetError> = {};
          for (const [key, value] of Object.entries(args.create as Record<string, { mailboxIds: Record<string, boolean>; keywords?: Record<string, boolean>; messageId?: string[]; to?: Array<{ email: string }>; cc?: Array<{ email: string }>; bcc?: Array<{ email: string }> }>)) {
            if (options.emailCreateError) {
              notCreated[key] = options.emailCreateError;
              continue;
            }
            const id = newId('email');
            const recipients = [...(value.to ?? []), ...(value.cc ?? []), ...(value.bcc ?? [])].map((a) => a.email);
            const email = {
              accountId, mailboxIds: value.mailboxIds, recipients, keywords: value.keywords,
              blobId: `blob-${id}`, size: 100, messageId: value.messageId ?? [`${id}@example.com`], threadId: `thread-${id}`,
            };
            emails.set(id, email);
            created[key] = { id, blobId: email.blobId, threadId: email.threadId, size: email.size };
          }
          if (Object.keys(created).length) result.created = created;
          if (Object.keys(notCreated).length) result.notCreated = notCreated;
        }
        if (args.update) {
          for (const [id, update] of Object.entries(args.update as Record<string, Record<string, unknown>>)) patch(id, update);
          result.updated = Object.fromEntries(Object.keys(args.update as object).map((id) => [id, null]));
        }
        if (args.destroy) {
          const destroyed: string[] = [];
          const notDestroyed: Record<string, SetError> = {};
          for (const id of args.destroy as string[]) {
            const refusal = options.refuseEmailDestroy?.(id);
            if (refusal) notDestroyed[id] = refusal;
            else if (emails.delete(id) || id.startsWith('draft-')) {
              destroyed.push(id);
              goneEmails.add(id);
            }
            else notDestroyed[id] = { type: 'notFound' };
          }
          result.destroyed = destroyed;
          if (Object.keys(notDestroyed).length) result.notDestroyed = notDestroyed;
        }
        return [[name, result, callId]];
      }
      case 'EmailSubmission/set': {
        const destroy = args.destroy as string[] | undefined;
        if (destroy) {
          const answer = options.destroyAnswer?.(destroy, callId);
          if (answer) return [answer];
          const destroyed: string[] = [];
          const notDestroyed: Record<string, SetError> = {};
          for (const id of destroy) {
            if (submissions.delete(id)) destroyed.push(id);
            else notDestroyed[id] = { type: 'notFound' };
          }
          return [[name, { accountId, destroyed, ...(Object.keys(notDestroyed).length ? { notDestroyed } : {}) }, callId]];
        }
        if (args.update) {
          const [id] = Object.keys(args.update as object);
          const answer = options.updateAnswer?.(id, callId);
          if (answer) return [answer];
          const submission = submissions.get(id);
          if (!submission) return [[name, { accountId, notUpdated: { [id]: { type: 'notFound' } } }, callId]];
          if (!submission.queued) {
            return [[name, { accountId, notUpdated: { [id]: { type: 'cannotUnsend', description: 'The requested message is no longer in the queue.' } } }, callId]];
          }
          submission.canceled = true;
          submission.queued = false;
          return [[name, { accountId, updated: { [id]: null } }, callId]];
        }
        const created: Record<string, Record<string, unknown>> = {};
        const notCreated: Record<string, SetError> = {};
        const successEmails: Record<string, string> = {};
        for (const [key, create] of Object.entries(args.create as Record<string, Record<string, unknown>>)) {
          const used = [...submissions.values()].filter((s) => s.accountId === accountId).length;
          if (version === '1.0' && options.quota != null && used >= options.quota) {
            notCreated[key] = { type: 'overQuota', description: OVER_QUOTA_DESCRIPTION };
            continue;
          }
          const refused = options.createAnswer?.(key, create, accountId);
          if (refused) {
            notCreated[key] = refused;
            continue;
          }
          let emailId = create.emailId as string;
          if (emailId.startsWith('#')) {
            const source = earlier.find(([method]) => method === 'Email/set' || method === 'Email/import');
            emailId = ((source?.[1].created as Record<string, { id: string }> | undefined)?.[emailId.slice(1)]?.id) ?? '';
            if (!emailId) {
              notCreated[key] = { type: 'invalidProperties', description: 'emailId not found' };
              continue;
            }
          }
          const holdFor = Number((create.envelope as { mailFrom?: { parameters?: { HOLDFOR?: string } } } | undefined)?.mailFrom?.parameters?.HOLDFOR ?? 0);
          // The RCPT stage runs while the submission is created, held or
          // not. A refused recipient is not queued; with none taken, nothing is.
          const recipients = (create.envelope as { rcptTo?: Array<{ email: string }> } | undefined)?.rcptTo?.map((r) => r.email)
            ?? emails.get(emailId)?.recipients ?? [];
          const deliveryStatus = Object.fromEntries(recipients.map((email) => {
            const reply = options.refuseRecipient?.(email);
            return [email, reply
              ? { delivered: 'no', smtpReply: reply, displayed: 'unknown' }
              : { delivered: 'queued', smtpReply: '250 2.1.5 Queued', displayed: 'unknown' }];
          }));
          const taken = recipients.length === 0 || Object.values(deliveryStatus).some((d) => d.delivered !== 'no');
          const submission = add({ accountId, emailId, sendAt: utcDate(Date.now() + holdFor * 1000), queued: taken, deliveryStatus });
          successEmails[key] = emailId;
          created[key] = version === '0.16.6'
            ? { id: submission.id }
            : { id: submission.id, sendAt: submission.sendAt, undoStatus: version === '1.0' && taken ? 'pending' : 'final' };
        }
        const responses: Array<[string, Record<string, unknown>, string]> = [[name, {
          accountId,
          ...(Object.keys(created).length ? { created } : {}),
          ...(Object.keys(notCreated).length ? { notCreated } : {}),
        }, callId]];
        // The implicit Email/set of onSuccessUpdateEmail / onSuccessDestroyEmail.
        if (Object.keys(created).length && (args.onSuccessUpdateEmail || args.onSuccessDestroyEmail)) {
          const implicit: Record<string, unknown> = { accountId };
          if (args.onSuccessUpdateEmail) {
            const updates = args.onSuccessUpdateEmail as Record<string, Record<string, unknown>>;
            for (const [ref, update] of Object.entries(updates)) patch(successEmails[ref.slice(1)] ?? ref, update);
            implicit.updated = Object.fromEntries(Object.keys(updates)
              .map((ref) => [successEmails[ref.slice(1)] ?? ref, null]));
          }
          if (args.onSuccessDestroyEmail) {
            implicit.destroyed = (args.onSuccessDestroyEmail as string[]).map((ref) => {
              const id = successEmails[ref.slice(1)] ?? ref;
              emails.delete(id);
              return id;
            });
          }
          responses.push(['Email/set', implicit, callId]);
        }
        return responses;
      }
      case 'EmailSubmission/query': {
        const now = Date.now();
        const all = [...submissions.values()].filter((s) => s.accountId === accountId);
        const visible = options.queryIgnoresFilter
          ? all
          : all
            .filter((s) => !!s.sendAt && Date.parse(s.sendAt) >= now - 3 * DAY)
            .filter((s) => matches(s, args.filter as Record<string, unknown> | undefined))
            .sort((a, b) => Date.parse(a.sendAt!) - Date.parse(b.sendAt!));
        const position = (args.position as number | undefined) ?? 0;
        const limit = (args.limit as number | undefined) ?? 5000;
        const ids = visible.slice(position, position + limit).map((s) => s.id);
        return [[name, {
          accountId, queryState: 'q1', canCalculateChanges: true, position, ids,
          ...(args.calculateTotal ? { total: visible.length } : {}),
        }, callId]];
      }
      case 'EmailSubmission/get': {
        // A creation id ("#1") names a submission created earlier in the same
        // request; unknown, the whole call is refused (as Stalwart does).
        const created = earlier.find(([method]) => method === 'EmailSubmission/set')?.[1].created as Record<string, { id: string }> | undefined;
        const requested = (args.ids as string[] | null) ?? [];
        const unresolved = requested.find((id) => id.startsWith('#') && !created?.[id.slice(1)]);
        if (unresolved) {
          return [['error', { type: 'invalidResultReference', description: `Id reference "${unresolved.slice(1)}" not found.` }, callId]];
        }
        const ids = requested.map((id) => (id.startsWith('#') ? created![id.slice(1)].id : id));
        const list: Array<Record<string, unknown>> = [];
        const notFound: string[] = [];
        for (const id of ids) {
          const s = submissions.get(id);
          if (!s || s.accountId !== accountId) {
            notFound.push(id);
            continue;
          }
          list.push({
            id: s.id, emailId: s.emailId, identityId: 'identity-1', ...(s.sendAt ? { sendAt: s.sendAt } : {}), undoStatus: computedStatus(s),
            ...(s.deliveryStatus ? { deliveryStatus: s.deliveryStatus } : {}),
            envelope: s.envelope ?? { mailFrom: { email: 'user@example.com' }, rcptTo: [{ email: 'bob@example.net' }] },
          });
        }
        return [[name, { accountId, state: 's1', list, notFound }, callId]];
      }
      case 'EmailSubmission/changes': {
        const created = [...submissions.values()].filter((s) => s.accountId === accountId).map((s) => s.id);
        return [[name, { accountId, oldState: args.sinceState, newState: 's-final', hasMoreChanges: false, created, updated: [], destroyed: [] }, callId]];
      }
      default:
        return [['error', { type: 'unknownMethod' }, callId]];
    }
  }

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const body = JSON.parse((init as { body: string }).body) as { methodCalls: MethodCall[] };
    requests.push(body.methodCalls);
    const refusal = options.refuseRequest?.(body.methodCalls);
    if (refusal === 'offline') throw Object.assign(new Error('Not available offline'), { name: 'OfflineUnavailableError' });
    if (refusal) {
      return {
        ok: false, status: refusal.status, headers: new Headers({ 'Retry-After': refusal.retryAfter }),
        text: () => Promise.resolve('{"type":"urn:ietf:params:jmap:error:limit","status":429}'),
      } as Response;
    }
    const drop = options.dropConnection?.(body.methodCalls);
    if (drop === 'before') throw new TypeError('Failed to fetch');
    const methodResponses: Array<[string, Record<string, unknown>, string]> = [];
    for (const call of body.methodCalls) methodResponses.push(...handle(call, methodResponses));
    if (drop === 'after') throw new TypeError('Failed to fetch');
    const payload = { methodResponses };
    return {
      ok: true,
      status: 200,
      text: () => Promise.resolve(JSON.stringify(payload)),
      json: () => Promise.resolve(payload),
    } as Response;
  });

  /** Every call of `method` across all requests, in wire order. */
  const calls = (method: string) => requests.flat().filter(([name]) => name === method).map(([, args]) => args);
  const destroys = () => calls('EmailSubmission/set').filter((args) => args.destroy);
  const destroyedIds = () => destroys().flatMap((args) => args.destroy as string[]);

  return { submissions, emails, requests, calls, destroys, destroyedIds, add };
}

interface ClientOptions {
  stalwart?: boolean;
  accounts?: string[];
  maxObjectsInSet?: number;
  maxObjectsInGet?: number;
}

function createClient({ stalwart = true, accounts = ['account-1'], maxObjectsInSet = 500, maxObjectsInGet = 500 }: ClientOptions = {}): JMAPClient {
  const client = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
  const submissionCapability = { maxDelayedSend: 7 * 24 * 60 * 60, submissionExtensions: { FUTURERELEASE: [] } };
  Object.assign(client, {
    apiUrl: 'https://jmap.example.com/api',
    accountId: 'account-1',
    username: 'user@example.com',
    capabilities: {
      'urn:ietf:params:jmap:core': { maxObjectsInSet, maxObjectsInGet },
      'urn:ietf:params:jmap:mail': {},
      'urn:ietf:params:jmap:submission': {},
      ...(stalwart ? { 'urn:stalwart:jmap': {}, 'urn:ietf:params:jmap:principals:owner': {} } : {}),
    },
    session: {
      primaryAccounts: {
        'urn:ietf:params:jmap:mail': 'account-1',
        'urn:ietf:params:jmap:submission': 'account-1',
      },
      accounts: Object.fromEntries(accounts.map((id) => [id, {
        name: id === 'account-1' ? 'user@example.com' : `${id}@example.com`,
        accountCapabilities: {
          'urn:ietf:params:jmap:mail': {},
          'urn:ietf:params:jmap:submission': submissionCapability,
          ...(stalwart ? { 'urn:stalwart:jmap': {}, 'urn:ietf:params:jmap:principals:owner': {} } : {}),
        },
      }])),
    },
  });
  return client;
}

function send(client: JMAPClient, opts: { to?: string[]; draftId?: string; delayedUntil?: string } = {}) {
  return client.sendEmail(
    opts.to ?? ['bob@example.net'], 'Subject', 'body',
    undefined, undefined, 'identity-1', 'user@example.com',
    opts.draftId,
    undefined, undefined, undefined, undefined, undefined,
    opts.delayedUntil,
    undefined,
    opts.draftId ? { draftAccountId: 'account-1', draftBlobId: `blob-of-${opts.draftId}` } : undefined,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
});

describe('destroying the record of an immediate send', () => {
  it('destroys it in its own request after the send on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0' });

    const result = await send(createClient());

    expect(result.emailSubmissionId).toBeDefined();
    expect(result.filingError).toBeUndefined();
    const last = server.requests.at(-1)!;
    expect(last).toEqual([['EmailSubmission/set', { accountId: 'account-1', destroy: [result.emailSubmissionId] }, '0']]);
    expect(server.submissions.size).toBe(0);
  });

  it('rides along with the old-draft cleanup on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0' });

    const result = await send(createClient(), { draftId: 'draft-old-1' });

    const cleanup = server.requests.at(-1)!;
    expect(cleanup).toEqual([
      ['Email/set', { accountId: 'account-1', destroy: ['draft-old-1'] }, '0'],
      ['EmailSubmission/set', { accountId: 'account-1', destroy: [result.emailSubmissionId] }, '1'],
    ]);
    expect(result.filingError).toBeUndefined();
  });

  it('does not turn a refused destroy into a filing warning on Stalwart 1.0', async () => {
    fakeStalwart({
      version: '1.0',
      destroyAnswer: (ids, callId) => ['EmailSubmission/set', { notDestroyed: { [ids[0]]: { type: 'forbidden' } } }, callId],
    });

    const alone = await send(createClient());
    const withDraft = await send(createClient(), { draftId: 'draft-old-1' });

    expect(alone.filingError).toBeUndefined();
    expect(withDraft.filingError).toBeUndefined();
  });

  it('does not turn a failed destroy call into a filing warning on Stalwart 1.0', async () => {
    fakeStalwart({
      version: '1.0',
      destroyAnswer: (_ids, callId) => ['error', { type: 'serverFail', description: 'boom' }, callId],
    });

    const result = await send(createClient(), { draftId: 'draft-old-1' });

    expect(result.filingError).toBeUndefined();
    expect(result.emailSubmissionId).toBeDefined();
  });

  it('still reports a refused old-draft destroy riding with it on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0' });

    // 'kept-draft' is unknown to the fake, so its destroy comes back notFound.
    const result = await send(createClient(), { draftId: 'kept-draft' });

    expect(result.filingError).toBe('notFound');
    expect(server.destroyedIds()).toEqual([result.emailSubmissionId]);
  });

  it('destroys the {id}-only record 0.16.6 creates', async () => {
    const server = fakeStalwart({ version: '0.16.6' });

    const result = await send(createClient());

    expect(server.destroyedIds()).toEqual([result.emailSubmissionId]);
  });

  it('leaves a held send alone although 0.16.12 reports it final', async () => {
    const server = fakeStalwart({ version: '0.16.12' });

    const result = await send(createClient(), { delayedUntil: new Date(Date.now() + 10_000).toISOString() });

    expect(result.scheduled).toBe(true);
    expect(server.destroys()).toEqual([]);
    expect(server.submissions.has(result.emailSubmissionId!)).toBe(true);
  });

  it('leaves undo-window and scheduled sends alone on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0' });
    const client = createClient();

    await send(client, { delayedUntil: new Date(Date.now() + 30_000).toISOString() });
    await send(client, { delayedUntil: new Date(Date.now() + 2 * HOUR).toISOString(), draftId: 'draft-old-1' });

    expect(server.destroys()).toEqual([]);
    expect(server.submissions.size).toBe(2);
  });

  // compose-p3-1: a send check that waits for the user used to eat the
  // Undo time, and a slow answer put it in the past, so the send failed.
  it('holds an Undo send for the whole delay however long the questions before it took', async () => {
    const server = fakeStalwart({ version: '1.0' });
    const clickedAt = Date.parse('2026-11-04T10:00:00Z');
    const now = vi.spyOn(Date, 'now').mockReturnValue(clickedAt);
    const delayedUntil = undoDelayUntil(5);
    // The user reads a plugin's question for 10 seconds.
    now.mockReturnValue(clickedAt + 10_000);

    const result = await send(createClient(), { delayedUntil });

    expect(result.scheduled).toBe(true);
    const create = server.requests.flat().find(([method, args]) => method === 'EmailSubmission/set' && args.create);
    const submission = Object.values(create![1].create as Record<string, { envelope: { mailFrom: { parameters: { HOLDFOR: string } } } }>)[0];
    // The delay and a second's margin, so a last-moment Undo still reaches the server.
    expect(submission.envelope.mailFrom.parameters.HOLDFOR).toBe('6');
    expect(Date.parse(result.sendAt!)).toBe(clickedAt + 10_000 + 6_000);
  });

  it('still refuses a picked time that has passed', async () => {
    fakeStalwart({ version: '1.0' });
    await expect(send(createClient(), { delayedUntil: new Date(Date.now() - 1_000).toISOString() }))
      .rejects.toThrow('Scheduled send time must be in the future');
  });

  it('leaves the record alone without urn:stalwart:jmap', async () => {
    const server = fakeStalwart({ version: '1.0' });

    await send(createClient({ stalwart: false }));
    await send(createClient({ stalwart: false }), { draftId: 'draft-old-1' });

    expect(server.destroys()).toEqual([]);
  });

  it('destroys the records of immediate raw sends on Stalwart 1.0, not of held ones', async () => {
    const server = fakeStalwart({ version: '1.0' });
    const client = createClient();
    vi.spyOn(client, 'uploadBlob').mockResolvedValue({ blobId: 'blob-1', size: 10, type: 'message/rfc822' });
    const raw = new Blob(['raw'], { type: 'message/rfc822' });

    const sent = await client.sendRawEmail(raw, 'identity-1', 'mb-sent', 'mb-drafts');
    const submitted = await client.submitRawEmail(raw, 'identity-1');
    const held = await client.sendRawEmail(raw, 'identity-1', 'mb-sent', 'mb-drafts', new Date(Date.now() + 60_000).toISOString());

    expect(server.destroyedIds()).toEqual([sent.emailSubmissionId, submitted.emailSubmissionId]);
    expect(server.submissions.has(held.emailSubmissionId!)).toBe(true);
  });
});

describe('prunableSubmissionIds', () => {
  it('picks canceled records and final ones whose sendAt has passed', () => {
    const now = Date.now();
    const ids = prunableSubmissionIds([
      { id: 'pending-future', undoStatus: 'pending', sendAt: utcDate(now + HOUR) },
      { id: 'pending-past', undoStatus: 'pending', sendAt: utcDate(now - HOUR) },
      { id: 'final-past', undoStatus: 'final', sendAt: utcDate(now - HOUR) },
      { id: 'final-future', undoStatus: 'final', sendAt: utcDate(now + HOUR) },
      { id: 'canceled-future', undoStatus: 'canceled', sendAt: utcDate(now + HOUR) },
      { id: 'canceled-no-sendAt', undoStatus: 'canceled' },
      { id: 'final-no-sendAt', undoStatus: 'final' },
    ], now);

    expect(ids).toEqual(['final-past', 'canceled-future', 'canceled-no-sendAt']);
  });
});

describe('pruneEmailSubmissions', () => {
  /** One record of each kind in `accountId`. */
  function seed(server: ReturnType<typeof fakeStalwart>, accountId: string) {
    const now = Date.now();
    return {
      pendingFuture: server.add({ accountId, id: `${accountId}-pending-future`, sendAt: utcDate(now + HOUR), queued: true }),
      pendingPast: server.add({ accountId, id: `${accountId}-pending-past`, sendAt: utcDate(now - HOUR), queued: true }),
      finalPast: server.add({ accountId, id: `${accountId}-final-past`, sendAt: utcDate(now - HOUR) }),
      canceledFuture: server.add({ accountId, id: `${accountId}-canceled-future`, sendAt: utcDate(now + HOUR), canceled: true }),
      noSendAt: server.add({ accountId, id: `${accountId}-no-sendAt` }),
    };
  }

  it('destroys canceled and delivered records in every submission account on Stalwart 1.0, never pending ones', async () => {
    const server = fakeStalwart({ version: '1.0' });
    seed(server, 'account-1');
    seed(server, 'shared-1');
    const client = createClient({ accounts: ['account-1', 'shared-1'], maxObjectsInSet: 1 });

    const destroyed = await client.pruneEmailSubmissions();

    expect(destroyed).toBe(4);
    // One destroy per record at maxObjectsInSet 1, each in its own account.
    expect(server.destroys().map((d) => `${d.accountId}: ${(d.destroy as string[]).join()}`).sort()).toEqual([
      'account-1: account-1-canceled-future', 'account-1: account-1-final-past',
      'shared-1: shared-1-canceled-future', 'shared-1: shared-1-final-past',
    ]);
    expect([...server.submissions.keys()].sort()).toEqual([
      'account-1-no-sendAt', 'account-1-pending-future', 'account-1-pending-past',
      'shared-1-no-sendAt', 'shared-1-pending-future', 'shared-1-pending-past',
    ]);
    // Each account is asked in its own request, candidates only.
    const queries = server.calls('EmailSubmission/query');
    expect(queries.map((q) => q.accountId)).toEqual(['account-1', 'shared-1']);
    expect(queries[0].filter).toEqual({ operator: 'OR', conditions: [{ before: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/) }, { undoStatus: 'canceled' }] });
    expect(queries[0].calculateTotal).toBe(true);
    expect(server.calls('EmailSubmission/get')[0].properties).toEqual(['id', 'emailId', 'sendAt', 'undoStatus']);
  });

  it('decides from EmailSubmission/get, not from what the query returns (0.16.12)', async () => {
    const server = fakeStalwart({ version: '0.16.12', queryIgnoresFilter: true });
    seed(server, 'account-1');

    await createClient().pruneEmailSubmissions();

    expect(server.destroyedIds().sort()).toEqual(['account-1-canceled-future', 'account-1-final-past']);
  });

  it('pages through the query and batches destroys by maxObjectsInSet on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0' });
    const now = Date.now();
    for (let i = 0; i < 5; i++) server.add({ accountId: 'account-1', id: `old-${i}`, sendAt: utcDate(now - (i + 1) * HOUR) });
    server.add({ accountId: 'account-1', id: 'held', sendAt: utcDate(now + HOUR), queued: true });

    await createClient({ maxObjectsInGet: 2, maxObjectsInSet: 2 }).pruneEmailSubmissions();

    expect(server.calls('EmailSubmission/query').map((q) => q.position)).toEqual([0, 2, 4]);
    expect(server.destroys().map((d) => (d.destroy as string[]).length)).toEqual([2, 2, 1]);
    expect([...server.submissions.keys()]).toEqual(['held']);
  });

  it('runs at most once per account every ten minutes unless forced on Stalwart 1.0', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const server = fakeStalwart({ version: '1.0' });
    const client = createClient();

    await client.pruneEmailSubmissions();
    await client.pruneEmailSubmissions();
    expect(server.calls('EmailSubmission/query')).toHaveLength(1);

    await client.pruneEmailSubmissions({ force: true });
    expect(server.calls('EmailSubmission/query')).toHaveLength(2);

    vi.setSystemTime(Date.now() + 11 * 60 * 1000);
    await client.pruneEmailSubmissions();
    expect(server.calls('EmailSubmission/query')).toHaveLength(3);
  });

  it('never rejects when the server is unreachable', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));

    await expect(createClient().pruneEmailSubmissions()).resolves.toBe(0);
  });
});

describe('overQuota on EmailSubmission/set create', () => {
  /** Fill the account with records the query no longer sees (sendAt 5 days back). */
  function fillWithOldRecords(server: ReturnType<typeof fakeStalwart>, count: number, queued = false) {
    const sendAt = utcDate(Date.now() - 5 * DAY);
    for (let i = 0; i < count; i++) server.add({ accountId: 'account-1', id: `old-${i}`, sendAt, queued });
  }

  it('prunes, walks the change log and submits again on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0', quota: 3 });
    fillWithOldRecords(server, 3);

    const result = await send(createClient(), { draftId: 'draft-old-1' });

    expect(result.emailSubmissionId).toBeDefined();
    const methods = server.requests.map((r) => r.map(([name, args]) => (
      name === 'EmailSubmission/set' ? `${name} ${Object.keys(args).find((k) => ['create', 'destroy', 'update'].includes(k))}` : name
    )).join(' + '));
    // Each create carries the get of its delivery status.
    expect(methods).toEqual([
      'Mailbox/get',
      'Identity/get',
      'x:AccountSettings/get',
      'Email/set + EmailSubmission/set create + EmailSubmission/get',
      'EmailSubmission/query + EmailSubmission/get',
      'EmailSubmission/changes',
      'EmailSubmission/get',
      // Whether the messages of those records are to be filed once more.
      'x:AccountSettings/get',
      'EmailSubmission/set destroy',
      'EmailSubmission/set create + EmailSubmission/get',
      // The old draft is read before it goes.
      'Email/get',
      'Email/set + EmailSubmission/set destroy',
    ]);
    expect(server.calls('EmailSubmission/changes')[0]).toEqual({ accountId: 'account-1', sinceState: 'n' });
    // The retry submits the Drafts copy the first attempt created.
    const creates = server.calls('EmailSubmission/set').filter((args) => args.create);
    expect((creates[1].create as Record<string, { emailId: string }>)['1'].emailId).toBe(result.emailId);
    expect(result.filingError).toBeUndefined();
  });

  it('does not walk the change log when the prune made room on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0', quota: 2 });
    server.add({ accountId: 'account-1', id: 'recent-final', sendAt: utcDate(Date.now() - HOUR) });
    server.add({ accountId: 'account-1', id: 'held', sendAt: utcDate(Date.now() + HOUR), queued: true });

    const result = await send(createClient());

    expect(result.emailSubmissionId).toBeDefined();
    expect(server.calls('EmailSubmission/changes')).toEqual([]);
    expect(server.submissions.has('held')).toBe(true);
  });

  it('only prunes when a server without urn:stalwart:jmap answers overQuota', async () => {
    const server = fakeStalwart({ version: '1.0', quota: 1 });
    fillWithOldRecords(server, 1);

    const error = await send(createClient({ stalwart: false })).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(SubmissionQuotaError);
    // Its overQuota need not be about submission records: no Stalwart wording.
    expect((error as SubmissionQuotaError).countsRecords).toBe(false);
    expect(server.calls('EmailSubmission/query')).toHaveLength(1);
    expect(server.calls('EmailSubmission/changes')).toEqual([]);
  });

  it('throws SubmissionQuotaError and removes the Drafts copy when the retry fails too on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0', quota: 2 });
    // Held for later: nothing may be destroyed.
    server.add({ accountId: 'account-1', id: 'held-1', sendAt: utcDate(Date.now() + DAY), queued: true });
    server.add({ accountId: 'account-1', id: 'held-2', sendAt: utcDate(Date.now() + 2 * DAY), queued: true });

    const error = await send(createClient(), { draftId: 'draft-old-1' }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(SubmissionQuotaError);
    expect((error as Error).message).toBe(OVER_QUOTA_DESCRIPTION);
    expect((error as SubmissionQuotaError).countsRecords).toBe(true);
    expect(jmapErrorType(error)).toBe('overQuota');
    expect(server.calls('EmailSubmission/set').filter((args) => args.create)).toHaveLength(2);
    // The copy made for this attempt is gone; the user's own draft stays.
    const destroyedEmails = server.calls('Email/set').flatMap((args) => (args.destroy as string[] | undefined) ?? []);
    expect(destroyedEmails).toHaveLength(1);
    expect(destroyedEmails[0]).toMatch(/^email-/);
    expect(destroyedEmails).not.toContain('draft-old-1');
    expect(server.emails.size).toBe(0);
    expect([...server.submissions.keys()].sort()).toEqual(['held-1', 'held-2']);
  });

  it('does not take the storage overQuota of Email/set for a submission quota on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0', emailCreateError: { type: 'overQuota', description: 'Account quota exceeded.' } });

    const error = await send(createClient()).catch((e: unknown) => e);

    expect(error).not.toBeInstanceOf(SubmissionQuotaError);
    expect(jmapErrorType(error)).toBe('overQuota');
    expect((error as Error).message).toContain('Account quota exceeded.');
    expect(server.calls('EmailSubmission/query')).toEqual([]);
  });

  describe('a reschedule', () => {
    const reschedule = (client: JMAPClient, delayedUntil: string) =>
      client.rescheduleEmailSubmission('original', 'email-x', 'identity-1', delayedUntil, 'account-1');
    /** Runs `outcome` with the read-back's wait skipped; resolves with its result or error. */
    async function withTimers<T>(outcome: Promise<T>): Promise<T | unknown> {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const settled = outcome.catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(REPLACEMENT_REREAD_MS + 1000);
        return await settled;
      } finally {
        vi.useRealTimers();
      }
    }

    it.each([true, false])('never submits twice after losing a replacement answer (visible %s)', async visible => {
      const server = fakeStalwart({
        intercept: ([name, args, callId]) => {
          if (name !== 'EmailSubmission/set' || !args.create) return;
          if (visible) server.add({ accountId: 'account-1', id: 'accepted', emailId: 'email-x', sendAt: utcDate(Date.now() + 2 * HOUR), queued: true });
          return [[name, { created: null }, callId]];
        },
      });
      server.add({ accountId: 'account-1', id: 'original', emailId: 'email-x', sendAt: utcDate(Date.now() + HOUR), queued: true });
      const outcome = await reschedule(createClient(), new Date(Date.now() + 2 * HOUR).toISOString()).catch((e: unknown) => e);
      expect(server.calls('EmailSubmission/set').filter(args => args.create)).toHaveLength(1);
      expect(server.calls('EmailSubmission/query')).toContainEqual(expect.objectContaining({ accountId: 'account-1', filter: { emailIds: ['email-x'] } }));
      expect(outcome).toMatchObject(visible ? { emailSubmissionId: 'accepted' } : { name: 'RescheduleDroppedError' });
    });

    // "Send now" holds the replacement for one second: by the time the
    // answer is read back it has usually gone out.
    it('takes a replacement that went out already when the answer was lost', async () => {
      const server = fakeStalwart({
        intercept: ([name, args, callId]) => {
          if (name !== 'EmailSubmission/set' || !args.create) return;
          server.add({ accountId: 'account-1', id: 'accepted', emailId: 'email-x', sendAt: utcDate(Date.now()), queued: false });
          return [[name, { created: null }, callId]];
        },
      });
      server.add({ accountId: 'account-1', id: 'original', emailId: 'email-x', sendAt: utcDate(Date.now() + HOUR), queued: true });

      const result = await reschedule(createClient(), new Date(Date.now() + 1000).toISOString());

      expect(result).toMatchObject({ emailSubmissionId: 'accepted' });
      expect(server.calls('EmailSubmission/set').filter(args => args.create)).toHaveLength(1);
      expect(server.calls('Email/set')).toEqual([]);
    });

    it.each(['before', 'after'] as const)('puts the message back in Drafts when the connection dropped %s the replacement and the server has none', async when => {
      const server = fakeStalwart({
        dropConnection: calls => calls.some(([name, args]) => name === 'EmailSubmission/set' && args.create) ? when : undefined,
        // `after`: the server ran the request, and refused the replacement.
        createAnswer: () => ({ type: 'forbidden' }),
      });
      server.add({ accountId: 'account-1', id: 'original', emailId: 'email-x', sendAt: utcDate(Date.now() + HOUR), queued: true });

      const error = await withTimers(reschedule(createClient(), new Date(Date.now() + 1000).toISOString()));

      expect(error).toBeInstanceOf(RescheduleDroppedError);
      expect((error as RescheduleDroppedError).inDrafts).toBe(true);
      expect(server.destroyedIds()).toEqual(['original']);
      // Read twice, REPLACEMENT_REREAD_MS apart, before believing "none".
      expect(server.calls('EmailSubmission/query')).toHaveLength(2);
      // No second create: the read-back is not proof that the first one
      // will never land.
      expect(server.calls('EmailSubmission/set').filter(args => args.create)).toHaveLength(1);
      expect(server.calls('Email/set')).toContainEqual(expect.objectContaining({
        update: { 'email-x': expect.objectContaining({ mailboxIds: { 'mb-drafts': true }, 'keywords/$draft': true }) },
      }));
    });

    // A slow server can finish the replacement after the first read-back.
    it('takes a replacement that shows up on the second read-back', async () => {
      let queries = 0;
      const server = fakeStalwart({
        dropConnection: calls => calls.some(([name, args]) => name === 'EmailSubmission/set' && args.create) ? 'before' : undefined,
        intercept: ([name]) => {
          if (name === 'EmailSubmission/query' && ++queries === 2) {
            server.add({ accountId: 'account-1', id: 'late', emailId: 'email-x', sendAt: utcDate(Date.now() + 1000), queued: true });
          }
          return undefined;
        },
      });
      server.add({ accountId: 'account-1', id: 'original', emailId: 'email-x', sendAt: utcDate(Date.now() + HOUR), queued: true });

      const result = await withTimers(reschedule(createClient(), new Date(Date.now() + 1000).toISOString()));

      expect(result).toMatchObject({ emailSubmissionId: 'late' });
      expect(queries).toBe(2);
      expect(server.calls('Email/set')).toEqual([]);
      expect(server.calls('EmailSubmission/set').filter(args => args.create)).toHaveLength(1);
    });

    // Refused before it ran, the replacement certainly doesn't exist: the
    // original goes back at its time, or the copy goes back to Drafts.
    const SEND_NOW = 1000;
    const LATER = 2 * HOUR;
    it.each([['Send now', SEND_NOW], ['a reschedule', LATER]])('puts the original back when %s is refused offline before it ran', async (_, inMs) => {
      let refused = false;
      const server = fakeStalwart({
        refuseRequest: calls => {
          if (refused || !calls.some(([name, args]) => name === 'EmailSubmission/set' && args.create)) return undefined;
          refused = true;
          return 'offline';
        },
      });
      server.add({ accountId: 'account-1', id: 'original', emailId: 'email-x', sendAt: utcDate(Date.now() + HOUR), queued: true });

      const error = await reschedule(createClient(), new Date(Date.now() + inMs).toISOString()).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(RescheduleRestoredError);
      const restored = server.submissions.get((error as RescheduleRestoredError).restoredSubmissionId)!;
      expect(restored.queued).toBe(true);
      expect(Math.abs(Date.parse(restored.sendAt!) - (Date.now() + HOUR))).toBeLessThan(5000);
      expect(server.calls('EmailSubmission/query')).toEqual([]);
    });

    it.each([['Send now', SEND_NOW], ['a reschedule', LATER]])('says where the message is when %s is refused with a 429 and the client must wait', async (_, inMs) => {
      const server = fakeStalwart({
        refuseRequest: calls => calls.some(([name, args]) => name === 'EmailSubmission/set' && args.create) ? { status: 429, retryAfter: '60' } : undefined,
      });
      server.add({ accountId: 'account-1', id: 'original', emailId: 'email-x', sendAt: utcDate(Date.now() + HOUR), queued: true });

      const error = await reschedule(createClient(), new Date(Date.now() + inMs).toISOString()).catch((e: unknown) => e);

      // Nothing ran, and the rate limit holds the restore and the move to
      // Drafts back too: not sent, still in Sent - never "check Sent".
      expect(error).toBeInstanceOf(RescheduleDroppedError);
      expect((error as RescheduleDroppedError).inDrafts).toBe(false);
      expect((error as RescheduleDroppedError).reason).toMatchObject({ name: 'RateLimitError' });
      expect(server.calls('EmailSubmission/query')).toEqual([]);
    });

    it('puts the copy back in Drafts when the replacement and the restore are refused before they ran', async () => {
      const server = fakeStalwart({
        refuseRequest: calls => calls.some(([name, args]) => name === 'EmailSubmission/set' && args.create) ? 'offline' : undefined,
      });
      server.add({ accountId: 'account-1', id: 'original', emailId: 'email-x', sendAt: utcDate(Date.now() + HOUR), queued: true });

      const error = await reschedule(createClient(), new Date(Date.now() + SEND_NOW).toISOString()).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(RescheduleDroppedError);
      expect((error as RescheduleDroppedError).inDrafts).toBe(true);
      // The replacement, then the restore of the original; no read-back.
      expect(server.calls('EmailSubmission/set').filter(args => args.create)).toHaveLength(2);
      expect(server.calls('EmailSubmission/query')).toEqual([]);
      expect(server.calls('Email/set')).toContainEqual(expect.objectContaining({
        update: { 'email-x': expect.objectContaining({ mailboxIds: { 'mb-drafts': true } }) },
      }));
    });

    it('reports a reschedule as unconfirmed when the replacement and its read-back both lost their answers', async () => {
      const server = fakeStalwart({
        dropConnection: calls => calls.some(([name, args]) => (name === 'EmailSubmission/set' && args.create) || name === 'EmailSubmission/query') ? 'after' : undefined,
      });
      server.add({ accountId: 'account-1', id: 'original', emailId: 'email-x', sendAt: utcDate(Date.now() + HOUR), queued: true });

      const error = await reschedule(createClient(), new Date(Date.now() + 1000).toISOString()).catch((e: unknown) => e);

      expect(error).toMatchObject({ name: 'SendUnconfirmedError' });
      expect(server.calls('EmailSubmission/set').filter(args => args.create)).toHaveLength(1);
      expect(server.calls('Email/set')).toEqual([]);
    });

    // The original is canceled, and its record destroyed, before the
    // replacement is created (#1308), so the replacement takes its place.
    it('needs no room at the limit on Stalwart 1.0', async () => {
      const server = fakeStalwart({ version: '1.0', quota: 2 });
      server.add({ accountId: 'account-1', id: 'original', emailId: 'email-x', sendAt: utcDate(Date.now() + HOUR), queued: true });
      server.add({ accountId: 'account-1', id: 'held', sendAt: utcDate(Date.now() + DAY), queued: true });

      const result = await reschedule(createClient(), new Date(Date.now() + 2 * HOUR).toISOString());

      expect(server.calls('EmailSubmission/set').filter((args) => args.create)).toHaveLength(1);
      expect(server.calls('EmailSubmission/query')).toEqual([]);
      expect(server.destroyedIds()).toEqual(['original']);
      expect([...server.submissions.keys()].sort()).toEqual(['held', result.emailSubmissionId].sort());
    });

    // The original is canceled by then: the message is no longer scheduled.
    it('throws SubmissionQuotaError when no room can be made, on Stalwart 1.0', async () => {
      // Over the limit already, as after the administrator lowered it.
      const server = fakeStalwart({ version: '1.0', quota: 2 });
      const original = server.add({ accountId: 'account-1', id: 'original', emailId: 'email-x', sendAt: utcDate(Date.now() + HOUR), queued: true });
      server.add({ accountId: 'account-1', id: 'held-1', sendAt: utcDate(Date.now() + DAY), queued: true });
      server.add({ accountId: 'account-1', id: 'held-2', sendAt: utcDate(Date.now() + 2 * DAY), queued: true });

      const error = await reschedule(createClient(), new Date(Date.now() + 2 * HOUR).toISOString()).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(RescheduleDroppedError);
      expect((error as RescheduleDroppedError).reason).toBeInstanceOf(SubmissionQuotaError);
      expect((error as RescheduleDroppedError).inDrafts).toBe(true);
      expect(original.canceled).toBe(true);
      // The replacement and the restore of the original, each tried again after the prune.
      expect(server.calls('EmailSubmission/set').filter((args) => args.create)).toHaveLength(4);
      expect([...server.submissions.keys()].sort()).toEqual(['held-1', 'held-2']);
    });

    it.each(['error', 'missing time', 'missing envelope'])('leaves the original queued and never sends at once when reading it returns %s', async (failure) => {
      const sendAt = utcDate(Date.now() + HOUR);
      const server = fakeStalwart({
        createAnswer: (_key, create) => {
          const hold = (create.envelope as { mailFrom?: { parameters?: { HOLDFOR?: string } } } | undefined)?.mailFrom?.parameters?.HOLDFOR;
          return hold ? { type: 'forbidden', description: 'Refused scheduled time' } : undefined;
        },
        intercept: ([name, args, callId]) => {
          if (name !== 'EmailSubmission/get' || !(args.properties as string[]).includes('envelope')) return;
          if (failure === 'error') return [['error', { type: 'serverFail' }, callId]];
          const envelope = { mailFrom: { email: 'user@example.com' }, rcptTo: [{ email: 'bob@example.net' }] };
          const record = { id: 'original', ...(failure === 'missing time' ? { envelope } : { sendAt }) };
          return [[name, { list: [record] }, callId]];
        },
      });
      server.add({ accountId: 'account-1', id: 'original', emailId: 'email-x', sendAt, queued: true });

      await expect(reschedule(createClient(), new Date(Date.now() + 2 * HOUR).toISOString())).rejects.toThrow();
      expect(server.calls('EmailSubmission/set')).toEqual([]);
      expect(server.submissions.has('original')).toBe(true);
    });

    it('restores to Drafts instead of sending at once when the original time passed before recovery', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const start = Date.now();
      const server = fakeStalwart({
        version: '1.0',
        createAnswer: (_key, create) => {
          const hold = (create.envelope as { mailFrom?: { parameters?: { HOLDFOR?: string } } } | undefined)?.mailFrom?.parameters?.HOLDFOR;
          if (!hold) return undefined;
          // Replacement takes long enough that the original send time passes.
          vi.setSystemTime(start + 2 * HOUR);
          return { type: 'forbidden', description: 'Refused new time' };
        },
      });
      server.add({
        accountId: 'account-1', id: 'original', emailId: 'email-x',
        sendAt: utcDate(start + HOUR), queued: true,
        envelope: { mailFrom: { email: 'user@example.com' }, rcptTo: [{ email: 'bob@example.net' }] },
      });

      const error = await reschedule(createClient(), new Date(start + 3 * HOUR).toISOString()).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(RescheduleDroppedError);
      expect((error as RescheduleDroppedError).inDrafts).toBe(true);
      // Only the refused replacement was attempted; recovery must not send without a hold.
      expect(server.calls('EmailSubmission/set').filter((args) => args.create)).toHaveLength(1);
      expect([...server.submissions.keys()]).toEqual([]);
    });

    it('stops without a replacement when the original went out already on Stalwart 1.0', async () => {
      const server = fakeStalwart({ version: '1.0' });
      server.add({ accountId: 'account-1', id: 'original', emailId: 'email-x', sendAt: utcDate(Date.now() - 1000) });

      // "Send now" of a message due any moment
      const error = await reschedule(createClient(), new Date(Date.now() + 1000).toISOString()).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(NoLongerScheduledError);
      expect((error as NoLongerScheduledError).sent).toBe(true);
      // A create would have sent the message twice.
      expect(server.calls('EmailSubmission/set').filter((args) => args.create)).toEqual([]);
    });

    it('stops when the original was cancelled elsewhere on Stalwart 1.0', async () => {
      const server = fakeStalwart({ version: '1.0' });
      server.add({ accountId: 'account-1', id: 'original', emailId: 'email-x', sendAt: utcDate(Date.now() + HOUR), canceled: true });

      const error = await reschedule(createClient(), new Date(Date.now() + 2 * HOUR).toISOString()).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(NoLongerScheduledError);
      expect((error as NoLongerScheduledError).sent).toBe(false);
      expect(server.calls('EmailSubmission/set').filter((args) => args.create)).toEqual([]);
    });

    it('takes the time spent off the hold of the replacement on Stalwart 1.0', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const start = Date.now();
      const server = fakeStalwart({
        version: '1.0',
        quota: 2,
        // Walking the change log takes ten minutes.
        intercept: ([name]) => {
          if (name === 'EmailSubmission/changes') vi.setSystemTime(Date.now() + 10 * 60 * 1000);
          return undefined;
        },
      });
      server.add({ accountId: 'account-1', id: 'original', emailId: 'email-x', sendAt: utcDate(start + 3 * HOUR), queued: true });
      fillWithOldRecords(server, 2);

      const result = await reschedule(createClient(), new Date(start + 2 * HOUR).toISOString());

      const holds = server.calls('EmailSubmission/set')
        .filter((args) => args.create)
        .map((args) => (args.create as Record<string, { envelope: { mailFrom: { parameters: { HOLDFOR: string } } } }>)
          .replacement.envelope.mailFrom.parameters.HOLDFOR);
      expect(holds.map(Number)).toEqual([2 * 60 * 60, 2 * 60 * 60 - 10 * 60]);
      expect(Math.abs(Date.parse(result.sendAt!) - (start + 2 * HOUR))).toBeLessThan(1000);
    });
  });

  describe('when no room can be made', () => {
    function fullOfHeldSends(options: FakeOptions = {}) {
      const server = fakeStalwart({ version: '1.0', quota: 2, ...options });
      server.add({ accountId: 'account-1', id: 'held-1', sendAt: utcDate(Date.now() + DAY), queued: true });
      server.add({ accountId: 'account-1', id: 'held-2', sendAt: utcDate(Date.now() + 2 * DAY), queued: true });
      return server;
    }

    it('searches again for every send the user starts on Stalwart 1.0', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const server = fullOfHeldSends();
      const client = createClient();
      const searches = () => server.calls('EmailSubmission/query').length + server.calls('EmailSubmission/changes').length;

      await expect(send(client)).rejects.toBeInstanceOf(SubmissionQuotaError);
      expect(searches()).toBe(2);

      await expect(send(client)).rejects.toBeInstanceOf(SubmissionQuotaError);
      expect(searches()).toBe(4);
    });

    // A search that found nothing used to hold off the next one for five
    // minutes, whoever sent: a held send that went out within them could not
    // make room, and every send failed with "ask your administrator".
    it('makes room once a held send went out, minutes after a search found nothing, on Stalwart 1.0', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const server = fakeStalwart({ version: '1.0', quota: 2 });
      const undoHold = server.add({ accountId: 'account-1', id: 'undo-hold', sendAt: utcDate(Date.now() + 60 * 1000), queued: true });
      server.add({ accountId: 'account-1', id: 'scheduled', sendAt: utcDate(Date.now() + DAY), queued: true });
      const client = createClient();

      await expect(send(client)).rejects.toBeInstanceOf(SubmissionQuotaError);

      // Two minutes later the undo hold has run out and its message left.
      vi.setSystemTime(Date.now() + 2 * 60 * 1000);
      undoHold.queued = false;
      const result = await send(client);

      expect(result.emailSubmissionId).toBeDefined();
      expect(server.destroyedIds()).toContain('undo-hold');
      expect(server.submissions.has('scheduled')).toBe(true);
    });

    it('searches again right away when the search itself failed on Stalwart 1.0', async () => {
      let failures = 1;
      const server = fullOfHeldSends({
        intercept: ([name, , callId]) => (name === 'EmailSubmission/query' && failures-- > 0
          ? [['error', { type: 'serverFail', description: 'Temporary failure' }, callId]]
          : undefined),
      });
      const client = createClient();

      await expect(send(client)).rejects.toBeInstanceOf(SubmissionQuotaError);
      await expect(send(client)).rejects.toBeInstanceOf(SubmissionQuotaError);

      expect(server.calls('EmailSubmission/query')).toHaveLength(2);
    });
  });

  it('submits the imported raw message again after making room on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0', quota: 1 });
    server.add({ accountId: 'account-1', id: 'delivered', sendAt: utcDate(Date.now() - HOUR) });
    const client = createClient();
    vi.spyOn(client, 'uploadBlob').mockResolvedValue({ blobId: 'blob-1', size: 10, type: 'message/rfc822' });

    const result = await client.sendRawEmail(new Blob(['raw']), 'identity-1', 'mb-sent', 'mb-drafts');

    const creates = server.calls('EmailSubmission/set').filter((args) => args.create);
    expect(creates).toHaveLength(2);
    expect((creates[1].create as Record<string, { emailId: string }>)['raw-submit'].emailId).toBe(result.emailId);
  });

  it('removes the imported raw message when the submission stays refused on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0', quota: 1 });
    server.add({ accountId: 'account-1', id: 'held', sendAt: utcDate(Date.now() + HOUR), queued: true });
    const client = createClient();
    vi.spyOn(client, 'uploadBlob').mockResolvedValue({ blobId: 'blob-1', size: 10, type: 'message/rfc822' });

    await expect(client.submitRawEmail(new Blob(['raw']), 'identity-1')).rejects.toBeInstanceOf(SubmissionQuotaError);

    expect(server.emails.size).toBe(0);
  });
});

describe('cancelEmailSubmission', () => {
  it('destroys the record in a request of its own once the cancel succeeded on 0.16', async () => {
    const server = fakeStalwart({ version: '0.16.6' });
    server.add({ accountId: 'account-1', id: 'held', sendAt: utcDate(Date.now() + HOUR), queued: true });

    await createClient().cancelEmailSubmission('held', 'account-1');

    expect(server.requests).toEqual([
      [['EmailSubmission/set', { accountId: 'account-1', update: { held: { undoStatus: 'canceled' } } }, '0']],
      [['EmailSubmission/set', { accountId: 'account-1', destroy: ['held'] }, '0']],
    ]);
  });

  it('sends no destroy when the cancel is refused on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0' });
    server.add({ accountId: 'account-1', id: 'gone', sendAt: utcDate(Date.now() - HOUR) });

    await expect(createClient().cancelEmailSubmission('gone', 'account-1')).rejects.toThrow('no longer in the queue');

    expect(server.destroys()).toEqual([]);
    expect(server.submissions.has('gone')).toBe(true);
  });

  it('sends no destroy when the cancel call fails on Stalwart 1.0', async () => {
    const server = fakeStalwart({
      version: '1.0',
      updateAnswer: (_id, callId) => ['error', { type: 'serverFail', description: 'Temporary failure' }, callId],
    });
    const held = server.add({ accountId: 'account-1', id: 'held', sendAt: utcDate(Date.now() + HOUR), queued: true });

    const error = await createClient().cancelEmailSubmission('held', 'account-1').catch((e: unknown) => e);

    expect(jmapErrorType(error)).toBe('serverFail');
    expect(server.destroys()).toEqual([]);
    // Still held, still cancellable.
    expect(held.queued).toBe(true);
    expect(server.submissions.has('held')).toBe(true);
  });
});

// Stalwart advertises 30 days whatever its `futureRelease` limit is, and
// refuses a longer hold at MAIL FROM (live, 1.1.0, default limit 7 days).
describe('a hold beyond the server limit (#1897)', () => {
  const ADVERTISED = 30 * 24 * 60 * 60;
  // A server whose futureRelease limit is below the 7 days Bulwark assumes.
  const LIMIT = 2 * 24 * 60 * 60;
  const holdRefusal = (_key: string, create: Record<string, unknown>): SetError | undefined => {
    const holdFor = Number((create.envelope as { mailFrom?: { parameters?: { HOLDFOR?: string } } } | undefined)?.mailFrom?.parameters?.HOLDFOR ?? 0);
    return holdFor > LIMIT
      ? { type: 'forbiddenMailFrom', description: `Server rejected MAIL-FROM: 501 5.5.4 Requested hold time exceeds maximum of ${LIMIT} seconds.` }
      : undefined;
  };
  const advertisingThirtyDays = () => {
    const client = createClient();
    const accounts = (client as unknown as { session: { accounts: Record<string, { accountCapabilities: Record<string, unknown> }> } }).session.accounts;
    accounts['account-1'].accountCapabilities['urn:ietf:params:jmap:submission'] = { maxDelayedSend: ADVERTISED, submissionExtensions: { FUTURERELEASE: [] } };
    return client;
  };

  it('learns the limit from a refused send, without trying another MAIL FROM', async () => {
    const server = fakeStalwart({ version: '1.0', createAnswer: holdRefusal });
    const client = advertisingThirtyDays();

    const sending = client.sendEmail(
      ['bob@example.net'], 'Subject', 'body',
      undefined, undefined, 'identity-1', 'alias@example.com',
      undefined, undefined, undefined, undefined, undefined, undefined,
      new Date(Date.now() + 5 * DAY).toISOString(),
      'alias@example.com',
    );

    await expect(sending).rejects.toBeInstanceOf(ScheduleTooLateError);
    expect(client.getMaxDelayedSend()).toBe(LIMIT);
    expect(server.requests.flat().filter(([name, args]) => name === 'EmailSubmission/set' && args.create)).toHaveLength(1);
  });

  it('puts a rescheduled message back at its old time, says why and learns the limit', async () => {
    const server = fakeStalwart({ version: '1.0', createAnswer: holdRefusal });
    const oldTime = utcDate(Date.now() + DAY);
    server.add({ accountId: 'account-1', id: 'original', emailId: 'email-x', sendAt: oldTime, queued: true });
    const client = advertisingThirtyDays();

    const error = await client.rescheduleEmailSubmission('original', 'email-x', 'identity-1', new Date(Date.now() + 5 * DAY).toISOString(), 'account-1')
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RescheduleRestoredError);
    expect((error as RescheduleRestoredError).reason).toBeInstanceOf(ScheduleTooLateError);
    const restored = server.submissions.get((error as RescheduleRestoredError).restoredSubmissionId)!;
    expect(Math.abs(Date.parse(restored.sendAt!) - Date.parse(oldTime))).toBeLessThan(2000);
    expect(client.getMaxDelayedSend()).toBe(LIMIT);
  });
});

describe('the hold limit an administrator configured', () => {
  const holdOf = (create: Record<string, unknown>) =>
    Number((create.envelope as { mailFrom?: { parameters?: { HOLDFOR?: string } } } | undefined)?.mailFrom?.parameters?.HOLDFOR ?? 0);
  const limitedTo = (days: number) => (_key: string, create: Record<string, unknown>): SetError | undefined =>
    holdOf(create) > days * 86400
      ? { type: 'forbiddenMailFrom', description: `Server rejected MAIL-FROM: 501 5.5.4 Requested hold time exceeds maximum of ${days * 86400} seconds.` }
      : undefined;
  const stalwartClient = (stalwart = true) => {
    const client = createClient({ stalwart });
    const accounts = (client as unknown as { session: { accounts: Record<string, { accountCapabilities: Record<string, unknown> }> } }).session.accounts;
    accounts['account-1'].accountCapabilities['urn:ietf:params:jmap:submission'] = { maxDelayedSend: 30 * 86400, submissionExtensions: { FUTURERELEASE: [] } };
    return client;
  };
  const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString();

  it.each([30, 60, 2])('finds a limit of %i days and leaves nothing on the server', async (days) => {
    const server = fakeStalwart({ version: '1.0', createAnswer: limitedTo(days) });
    const client = stalwartClient();

    await expect(client.findMaxDelayedSend()).resolves.toBe(days * 86400);

    expect(client.getMaxDelayedSend()).toBe(days * 86400);
    expect(server.submissions.size).toBe(0);
  });

  it('schedules 20 days ahead when the server allows 30', async () => {
    const server = fakeStalwart({ version: '1.0', createAnswer: limitedTo(30) });

    const result = await send(stalwartClient(), { delayedUntil: inDays(20) });

    expect(Math.abs(Date.parse(server.submissions.get(result.emailSubmissionId!)!.sendAt!) - Date.now() - 20 * DAY)).toBeLessThan(5000);
  });

  it('refuses 20 days before writing a message when the server allows 7', async () => {
    const server = fakeStalwart({ version: '1.0', createAnswer: limitedTo(7) });

    await expect(send(stalwartClient(), { delayedUntil: inDays(20) })).rejects.toBeInstanceOf(ScheduleTooLateError);

    expect(server.emails.size).toBe(0);
  });

  it('keeps the original schedule untouched when the new time is beyond the limit', async () => {
    const server = fakeStalwart({ version: '1.0', createAnswer: limitedTo(7) });
    server.add({ accountId: 'account-1', id: 'original', emailId: 'email-x', sendAt: utcDate(Date.now() + DAY), queued: true });

    await expect(stalwartClient().rescheduleEmailSubmission('original', 'email-x', 'identity-1', inDays(20), 'account-1'))
      .rejects.toBeInstanceOf(ScheduleTooLateError);

    expect(server.submissions.get('original')).toMatchObject({ queued: true, canceled: false });
  });

  it('asks nothing for a time within the known limit', async () => {
    const server = fakeStalwart({ version: '1.0', createAnswer: limitedTo(30) });

    await send(stalwartClient(), { delayedUntil: inDays(3) });

    expect(server.calls('EmailSubmission/set').filter((args) => args.create)).toHaveLength(1);
  });

  it('notices a limit raised since it was learned', async () => {
    let days = 7;
    fakeStalwart({ version: '1.0', createAnswer: (key, create) => limitedTo(days)(key, create) });
    const client = stalwartClient();
    await client.findMaxDelayedSend();
    days = 30;

    await expect(send(client, { delayedUntil: inDays(20) })).resolves.toMatchObject({ scheduled: true });
  });

  it('withdraws the question when a server without a limit takes it', async () => {
    const server = fakeStalwart({ version: '1.0' });

    await stalwartClient().findMaxDelayedSend();

    expect([...server.submissions.values()].filter((s) => s.queued)).toEqual([]);
  });

  it('has nothing queued on a server without a limit, also when it can no longer be cancelled', async () => {
    const cancels: string[] = [];
    const server = fakeStalwart({
      version: '1.0',
      refuseRecipient: (email) => email === 'user@example.com' ? undefined : '550 5.1.1 Mailbox does not exist.',
      updateAnswer: (id, callId) => { cancels.push(id); return ['error', { type: 'serverFail' }, callId]; },
    });

    await expect(stalwartClient().findMaxDelayedSend()).resolves.toBeGreaterThan(30 * 86400);

    expect(cancels).toEqual([]);
    expect(server.submissions.size).toBe(0);
  });

  it('cancels again when the first cancel gets no answer', async () => {
    let failures = 1;
    const server = fakeStalwart({
      version: '1.0',
      updateAnswer: (_id, callId) => failures-- > 0 ? ['error', { type: 'serverFail' }, callId] : undefined,
    });

    await stalwartClient().findMaxDelayedSend();

    expect([...server.submissions.values()].filter((s) => s.queued)).toEqual([]);
  });

  it('asks nothing of a server without delayed send, nor through the mail proxy', async () => {
    const server = fakeStalwart({ version: '1.0' });
    const client = stalwartClient(false);
    const accounts = (client as unknown as { session: { accounts: Record<string, { accountCapabilities: Record<string, unknown> }> } }).session.accounts;
    accounts['account-1'].accountCapabilities['urn:ietf:params:jmap:submission'] = { maxDelayedSend: 0, submissionExtensions: {} };

    await expect(client.findMaxDelayedSend()).resolves.toBe(0);
    await expect(send(client, { delayedUntil: inDays(20) })).rejects.toThrow('not supported');

    expect(server.calls('EmailSubmission/set')).toEqual([]);
    expect(server.emails.size).toBe(0);
  });

  it('keeps 7 days when there is no message to ask with or the server fails', async () => {
    fakeStalwart({ version: '1.0', emptyAccount: true, createAnswer: limitedTo(30) });
    await expect(stalwartClient().findMaxDelayedSend()).resolves.toBe(7 * 86400);
    fakeStalwart({ version: '1.0', intercept: ([, , id]) => [['error', { type: 'serverFail' }, id]] });
    await expect(stalwartClient().findMaxDelayedSend()).resolves.toBe(7 * 86400);
  });

  it('leaves a send for the next try when the connection drops while asking', async () => {
    const server = fakeStalwart({ version: '1.0', createAnswer: limitedTo(30), dropConnection: (calls) => calls.some(([name]) => name === 'Email/query') ? 'before' : undefined });

    await expect(send(stalwartClient(), { delayedUntil: inDays(20) })).rejects.toMatchObject({ name: 'SendNotStartedError' });

    expect(server.emails.size).toBe(0);
  });

  it('makes room for the question at a full submission quota', async () => {
    const server = fakeStalwart({ version: '1.0', quota: 1, createAnswer: limitedTo(30) });
    server.add({ accountId: 'account-1', id: 'sent', sendAt: utcDate(Date.now() - HOUR) });

    await expect(stalwartClient().findMaxDelayedSend()).resolves.toBe(30 * 86400);
  });

  it('trusts what other servers advertise without asking', async () => {
    const server = fakeStalwart({ version: '1.0' });

    await expect(stalwartClient(false).findMaxDelayedSend()).resolves.toBe(30 * 86400);

    expect(server.requests).toEqual([]);
  });

  it('offers Scheduled when only a shared submission account can delay mail', () => {
    const client = createClient({ accounts: ['account-1', 'team'] });
    const session = client.getSessionSnapshot() as { accounts: Record<string, { accountCapabilities: Record<string, unknown> }> };
    const submission = 'urn:ietf:params:jmap:submission';
    session.accounts['account-1'].accountCapabilities[submission] = {};
    expect(client.hasDelayedSend()).toBe(false);
    expect(client.hasScheduledMailbox()).toBe(true);
    session.accounts.team.accountCapabilities[submission] = {};
    expect(client.hasScheduledMailbox()).toBe(false);
  });

  it('keeps learned hold limits separate per submission account and validates sends against the sending account', async () => {
    const limits: Record<string, number> = { 'account-1': 7 * 86400, team: 30 * 86400 };
    const server = fakeStalwart({
      version: '1.0',
      createAnswer: (_key, create, accountId) => {
        const limit = limits[accountId] ?? 7 * 86400;
        return holdOf(create) > limit
          ? { type: 'forbiddenMailFrom', description: `Server rejected MAIL-FROM: 501 5.5.4 Requested hold time exceeds maximum of ${limit} seconds.` }
          : undefined;
      },
    });
    const client = createClient({ accounts: ['account-1', 'team'] });
    const session = (client as unknown as { session: { accounts: Record<string, { accountCapabilities: Record<string, unknown> }> }; accounts: Record<string, unknown> }).session;
    for (const id of ['account-1', 'team']) {
      session.accounts[id].accountCapabilities['urn:ietf:params:jmap:submission'] = { maxDelayedSend: 30 * 86400, submissionExtensions: { FUTURERELEASE: [] } };
    }
    (client as unknown as { accounts: Record<string, unknown> }).accounts = session.accounts;

    // Primary learns 7 days; shared learns 30 days.
    await expect(client.findMaxDelayedSend('account-1')).resolves.toBe(7 * 86400);
    await expect(client.findMaxDelayedSend('team')).resolves.toBe(30 * 86400);
    expect(client.getMaxDelayedSend('account-1')).toBe(7 * 86400);
    expect(client.getMaxDelayedSend('team')).toBe(30 * 86400);

    // Scheduling 20 days ahead from the shared account succeeds despite primary's 7-day limit.
    const result = await client.sendEmail(
      ['bob@example.net'], 'Subject', 'body',
      undefined, undefined, 'identity-1', 'team@example.com',
      undefined, undefined, undefined, undefined, undefined, undefined,
      inDays(20),
    );
    expect(result.scheduled).toBe(true);
    expect(result.submissionAccountId).toBe('team');

    // A tiny limit learned on the shared account must not clamp Undo send on the primary account.
    limits.team = 2;
    await expect(client.findMaxDelayedSend('team')).resolves.toBe(2);
    expect(client.getMaxDelayedSend('team')).toBe(2);
    expect(client.getMaxDelayedSend('account-1')).toBe(7 * 86400);
    const undo = await send(client, { delayedUntil: undoDelayUntil(10) });
    const submitted = server.submissions.get(undo.emailSubmissionId!)!;
    expect(Date.parse(submitted.sendAt!) - Date.now()).toBeGreaterThan(8_000);
  });

  it('recomputes remaining hold seconds right before submission for exact times, while keeping full Undo delay', async () => {
    vi.useFakeTimers();
    const start = Date.parse('2026-12-28T12:00:00Z');
    vi.setSystemTime(start);
    const server = fakeStalwart({
      version: '1.0',
      intercept: ([name]) => {
        // Simulate 15 seconds spent preparing / uploading before EmailSubmission/set.
        if (name === 'Mailbox/get') vi.setSystemTime(Date.now() + 15_000);
        return undefined;
      },
    });
    const client = stalwartClient();

    await send(client, { delayedUntil: new Date(start + 60_000).toISOString() });
    const exactHold = holdOf(Object.values(server.calls('EmailSubmission/set')[0].create as Record<string, Record<string, unknown>>)[0]);
    expect(exactHold).toBe(45);

    vi.setSystemTime(start);
    await send(client, { delayedUntil: undoDelayUntil(10) });
    const undoHold = holdOf(Object.values(server.calls('EmailSubmission/set')[1].create as Record<string, Record<string, unknown>>)[0]);
    expect(undoHold).toBeGreaterThanOrEqual(10);
  });
});

describe('sendReadReceipt', () => {
  function mdnClient(options: ClientOptions = {}) {
    const client = createClient(options);
    vi.spyOn(client, 'uploadBlob').mockResolvedValue({ blobId: 'blob-mdn', size: 10, type: 'message/rfc822' });
    vi.spyOn(client, 'getMailboxes').mockResolvedValue([
      { id: 'mb-drafts', name: 'Drafts', role: 'drafts' },
      { id: 'mb-sent', name: 'Sent', role: 'sent' },
    ] as never);
    return client;
  }

  const receipt = {
    to: 'sender@example.net',
    fromEmail: 'user@example.com',
    identityId: 'identity-1',
    originalMessageId: 'orig@example.net',
    originalSubject: 'Hello',
  };

  it('destroys its record once sent on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0' });

    await mdnClient().sendReadReceipt(receipt);

    expect(server.destroys()).toHaveLength(1);
    expect(server.submissions.size).toBe(0);
    // The receipt itself stays in Sent.
    expect(server.emails.size).toBe(1);
  });

  it('takes the receipt back out of Sent when the submission is refused on 0.16', async () => {
    const server = fakeStalwart({
      version: '0.16.12',
      createAnswer: () => ({ type: 'forbiddenFrom', description: 'Envelope mailFrom does not match identity email address.' }),
    });

    await expect(mdnClient().sendReadReceipt(receipt)).rejects.toThrow('MDN submission failed: Envelope mailFrom does not match');

    expect(server.emails.size).toBe(0);
  });

  it('treats a method-level error as a failed receipt on Stalwart 1.0', async () => {
    const server = fakeStalwart({
      version: '1.0',
      intercept: ([name, args, callId]) => (name === 'EmailSubmission/set' && args.create
        ? [['error', { type: 'serverFail', description: 'Temporary failure' }, callId]]
        : undefined),
    });

    const error = await mdnClient().sendReadReceipt(receipt).catch((e: unknown) => e);

    expect(jmapErrorType(error)).toBe('serverFail');
    expect(server.emails.size).toBe(0);
  });

  it('throws SubmissionQuotaError at a full quota and leaves nothing in Sent on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0', quota: 1 });
    server.add({ accountId: 'account-1', id: 'held', sendAt: utcDate(Date.now() + HOUR), queued: true });

    await expect(mdnClient().sendReadReceipt(receipt)).rejects.toBeInstanceOf(SubmissionQuotaError);

    expect(server.calls('EmailSubmission/set').filter((args) => args.create)).toHaveLength(2);
    expect(server.emails.size).toBe(0);
  });

  it('does not search again for automatic receipts for a few minutes after finding nothing that can go on Stalwart 1.0', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const server = fakeStalwart({ version: '1.0', quota: 1 });
    server.add({ accountId: 'account-1', id: 'held', sendAt: utcDate(Date.now() + DAY), queued: true });
    const client = mdnClient();
    const searches = () => server.calls('EmailSubmission/query').length + server.calls('EmailSubmission/changes').length;
    const automatic = { ...receipt, automatic: true };

    await expect(client.sendReadReceipt(automatic)).rejects.toBeInstanceOf(SubmissionQuotaError);
    expect(searches()).toBe(2);

    // Every further automatic receipt only tries the create once more ...
    await expect(client.sendReadReceipt(automatic)).rejects.toBeInstanceOf(SubmissionQuotaError);
    expect(searches()).toBe(2);
    expect(server.calls('EmailSubmission/set').filter((args) => args.create)).toHaveLength(4);

    // ... while one the user sends looks again,
    await expect(client.sendReadReceipt(receipt)).rejects.toBeInstanceOf(SubmissionQuotaError);
    expect(searches()).toBe(4);

    // and so do automatic ones after a few minutes.
    vi.setSystemTime(Date.now() + 5 * 60 * 1000);
    await expect(client.sendReadReceipt(automatic)).rejects.toBeInstanceOf(SubmissionQuotaError);
    expect(searches()).toBe(6);
  });
});

describe('getScheduledEmails', () => {
  it('reads every page of the query, so mail scheduled furthest ahead is listed on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0' });
    const now = Date.now();
    for (let i = 0; i < 60; i++) server.add({ accountId: 'account-1', id: `delivered-${i}`, sendAt: utcDate(now - (i + 1) * 60_000) });
    server.add({ accountId: 'account-1', id: 'later', emailId: 'email-later', sendAt: utcDate(now + DAY), queued: true });
    const result = await createClient().getScheduledEmails(50, 0);

    expect(result.emails.map((email) => email.emailSubmissionId)).toEqual(['later']);
    expect(server.calls('EmailSubmission/query').map((q) => q.position)).toEqual([0, 50]);
  });

  // Live on 0.16.27: the member's own scheduled mail and the group's were
  // both submission "f" of message "maaaaad". Both rows came out as the
  // group's message in the group account, and cancelling the own one
  // cancelled the group's.
  it('keeps two accounts\' submissions apart when their ids are the same', async () => {
    const client = createClient({ accounts: ['account-1', 'team'] });
    const sendAt = utcDate(Date.now() + HOUR);
    vi.spyOn(client as unknown as { request: (calls: MethodCall[]) => Promise<unknown> }, 'request')
      .mockImplementation(async (calls: MethodCall[]) => {
        const [name, args, callId] = calls[0];
        const accountId = args.accountId as string;
        if (name === 'EmailSubmission/query') return { methodResponses: [[name, { accountId, ids: ['f'], total: 1 }, callId]] };
        if (name === 'EmailSubmission/get') {
          return { methodResponses: [[name, { accountId, list: [{ id: 'f', emailId: 'maaaaad', identityId: 'b', sendAt, undoStatus: 'pending' }] }, callId]] };
        }
        if (name === 'Email/get') {
          return { methodResponses: [[name, { accountId, list: [{ id: 'maaaaad', subject: `from ${accountId}`, mailboxIds: {}, keywords: {} }] }, callId]] };
        }
        throw new Error(`unexpected ${name}`);
      });

    const { emails } = await client.getScheduledEmails(50, 0);

    expect(emails.map((email) => [email.scheduledAccountId, email.subject]).sort()).toEqual([
      ['account-1', 'from account-1'],
      ['team', 'from team'],
    ]);
    // The group's row is read, keyed and threaded in its own account.
    expect(emails.map((email) => email.sourceAccountId).sort()).toEqual(['team', undefined]);
  });
});

/**
 * Stalwart runs the SMTP RCPT stage while it creates a submission, held or
 * not, and records each refused recipient as `delivered: "no"` with its reply:
 * a relay it doesn't allow ("550 5.1.2 Relay not allowed.") or a throttle that
 * is used up ("452 4.4.5 Rate limit exceeded, try again later."). The create
 * still succeeds - undoStatus final when it took nobody - and
 * onSuccessUpdateEmail files the message in Sent. Seen live on 0.16.23 and
 * 1.0; 0.16.6 records it the same way (submission/set.rs).
 */
describe('recipients the server refuses', () => {
  const relayOff = (email: string) => (email.endsWith('@example.net') ? RELAY_DENIED : undefined);

  it.each(['1.0', '0.16.12', '0.16.6'] as const)('fails a send that every recipient was refused for on Stalwart %s, keeping the draft', async (version) => {
    const server = fakeStalwart({ version, refuseRecipient: relayOff });

    const error = await send(createClient(), { to: ['nobody@example.net'], draftId: 'draft-old-1' }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RecipientsRejectedError);
    expect((error as RecipientsRejectedError).recipients).toEqual([{ email: 'nobody@example.net', smtpReply: RELAY_DENIED }]);
    // The copy filed in Sent is gone, the user's draft is not ...
    expect(server.emails.size).toBe(0);
    const destroyedEmails = server.calls('Email/set').flatMap((args) => (args.destroy as string[] | undefined) ?? []);
    expect(destroyedEmails).not.toContain('draft-old-1');
    // ... and so is the record, which can neither go out nor be cancelled.
    expect(server.submissions.size).toBe(0);
  });

  it('fails a held send (undo send) the same way on Stalwart 1.0: it is refused when created', async () => {
    const server = fakeStalwart({ version: '1.0', refuseRecipient: relayOff });

    const error = await send(createClient(), { to: ['nobody@example.net'], delayedUntil: new Date(Date.now() + 10_000).toISOString() })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RecipientsRejectedError);
    expect(server.emails.size).toBe(0);
    expect(server.submissions.size).toBe(0);
  });

  it('takes a used-up throttle for a refusal too on Stalwart 1.0', async () => {
    fakeStalwart({ version: '1.0', refuseRecipient: () => RATE_LIMITED });

    const error = await send(createClient(), { to: ['bob@example.org'] }).catch((e: unknown) => e);

    expect((error as RecipientsRejectedError).recipients).toEqual([{ email: 'bob@example.org', smtpReply: RATE_LIMITED }]);
  });

  it.each(['1.0', '0.16.12'] as const)('names the refused recipients and sends to the others on Stalwart %s', async (version) => {
    const server = fakeStalwart({ version, refuseRecipient: relayOff });

    const result = await send(createClient(), { to: ['bob@example.org', 'nobody@example.net'], draftId: 'draft-old-1' });

    expect(result.rejectedRecipients).toEqual([{ email: 'nobody@example.net', smtpReply: RELAY_DENIED }]);
    expect(result.filingError).toBeUndefined();
    // Sent as usual: the draft goes, the message is filed in Sent.
    expect(server.calls('Email/set').flatMap((args) => (args.destroy as string[] | undefined) ?? [])).toContain('draft-old-1');
    expect([...server.emails.values()].map((email) => email.mailboxIds)).toEqual([{ 'mb-sent': true }]);
  });

  it('reads the delivery status in the send request, before the record is destroyed, on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0', refuseRecipient: relayOff });

    const result = await send(createClient(), { to: ['bob@example.org', 'nobody@example.net'] });

    expect(server.requests[2].map(([name]) => name)).toEqual(['Email/set', 'EmailSubmission/set', 'EmailSubmission/get']);
    expect(server.requests[2][2][1]).toEqual({ accountId: 'account-1', ids: ['#1'], properties: ['deliveryStatus'] });
    expect(server.requests.at(-1)).toEqual([['EmailSubmission/set', { accountId: 'account-1', destroy: [result.emailSubmissionId] }, '0']]);
  });

  it('sends as before when the server tells nothing about the recipients', async () => {
    fakeStalwart({
      version: '1.0',
      refuseRecipient: relayOff,
      intercept: ([name, , callId]) => (name === 'EmailSubmission/get' ? [['error', { type: 'unknownMethod' }, callId]] : undefined),
    });

    const result = await send(createClient(), { to: ['nobody@example.net'] });

    expect(result.emailSubmissionId).toBeDefined();
    expect(result.rejectedRecipients).toBeUndefined();
    // The get's own failure is neither a failed send nor a filing problem.
    expect(result.filingError).toBeUndefined();
  });

  it("reports a refused create with the create's own reason, not the get's", async () => {
    fakeStalwart({ version: '1.0', createAnswer: () => ({ type: 'forbiddenToSend', description: 'Sending is disabled for this account.' }) });

    const error = await send(createClient(), { to: ['bob@example.org'] }).catch((e: unknown) => e);

    expect(jmapErrorType(error)).toBe('forbiddenToSend');
    expect((error as Error).message).toContain('Sending is disabled for this account.');
  });

  it('fails a reschedule every recipient is refused for, and leaves no dead record, on Stalwart 1.0', async () => {
    let throttled = false;
    const server = fakeStalwart({ version: '1.0', refuseRecipient: () => (throttled ? RATE_LIMITED : undefined) });
    server.add({ accountId: 'account-1', id: 'original', emailId: 'email-x', sendAt: utcDate(Date.now() + HOUR), queued: true });
    throttled = true;

    const error = await createClient()
      .rescheduleEmailSubmission('original', 'email-x', 'identity-1', new Date(Date.now() + 1000).toISOString(), 'account-1')
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RescheduleDroppedError);
    expect((error as RescheduleDroppedError).reason).toBeInstanceOf(RecipientsRejectedError);
    // The restore of the original is refused the same way; neither record stays.
    expect(server.calls('EmailSubmission/set').filter((args) => args.create)).toHaveLength(2);
    expect(server.submissions.size).toBe(0);
  });

  // "Send now" and "Reschedule" cancel the original and then create a
  // replacement (#1308). The server checks the recipients again for the
  // replacement: the 25/h throttle may be used up for one of them by now.
  describe('when a reschedule\'s replacement is refused for some recipients', () => {
    // A message held for an hour, with what the server answered when it took it.
    const addOriginal = (server: ReturnType<typeof fakeStalwart>, status: Record<string, 'queued' | 'no'>) => server.add({
      accountId: 'account-1', id: 'original', emailId: 'email-x', sendAt: utcDate(Date.now() + HOUR), queued: true,
      envelope: { mailFrom: { email: 'user@example.com' }, rcptTo: Object.keys(status).map((email) => ({ email })) },
      deliveryStatus: Object.fromEntries(Object.entries(status).map(([email, delivered]) => [email, {
        delivered, smtpReply: delivered === 'no' ? RELAY_DENIED : '250 2.1.5 Queued', displayed: 'unknown',
      }])),
    });
    const sendNow = () => createClient()
      .rescheduleEmailSubmission('original', 'email-x', 'identity-1', new Date(Date.now() + 1000).toISOString(), 'account-1');
    const throttledFor = (address: string) => (email: string) => (email === address ? RATE_LIMITED : undefined);

    it.each(['1.0', '0.16.12'] as const)('goes ahead for the recipients taken and names the refused one on Stalwart %s', async (version) => {
      const server = fakeStalwart({ version, refuseRecipient: throttledFor('bob@example.org') });
      const original = addOriginal(server, { 'alice@example.org': 'queued', 'bob@example.org': 'queued' });

      const result = await sendNow();

      expect(result.rejectedRecipients).toEqual([{ email: 'bob@example.org', smtpReply: RATE_LIMITED }]);
      expect(original.canceled).toBe(true);
      expect([...server.submissions.keys()]).toEqual([result.emailSubmissionId]);
    });

    it.each(['1.0', '0.16.12'] as const)('goes ahead when only a recipient the original was refused for is refused again, and names it, on Stalwart %s', async (version) => {
      const server = fakeStalwart({ version, refuseRecipient: (email) => (email.endsWith('@example.net') ? RELAY_DENIED : undefined) });
      const original = addOriginal(server, { 'alice@example.org': 'queued', 'nobody@example.net': 'no' });

      const result = await sendNow();

      expect(result.rejectedRecipients).toEqual([{ email: 'nobody@example.net', smtpReply: RELAY_DENIED }]);
      expect(original.canceled).toBe(true);
      expect([...server.submissions.keys()]).toEqual([result.emailSubmissionId]);
    });
  });
});

describe('shared accounts that refuse the submission prune', () => {
  const refuseShared = (accountId: string) => ([, args, callId]: MethodCall) => (args.accountId === accountId
    ? [['error', { type: 'forbidden', description: `You are not an owner of account ${accountId}` }, callId]] as Array<[string, Record<string, unknown>, string]>
    : undefined);

  // 0.16.23 lists an account that shared only an address book or a calendar
  // with the submission capability, then refuses its records.
  it('leaves such an account alone for the session, without a warning, on 0.16', async () => {
    const server = fakeStalwart({ version: '0.16.12', intercept: refuseShared('userb') });
    const client = createClient({ accounts: ['account-1', 'userb'] });

    await client.pruneEmailSubmissions({ force: true });
    await client.pruneEmailSubmissions({ force: true });
    await client.getScheduledEmails();

    expect(server.calls('EmailSubmission/query').map((q) => q.accountId)).toEqual(['account-1', 'userb', 'account-1', 'account-1']);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('keeps pruning a group account the user belongs to on 1.0', async () => {
    const server = fakeStalwart({ version: '1.0' });
    const client = createClient({ accounts: ['account-1', 'team'] });

    await client.pruneEmailSubmissions({ force: true });
    await client.pruneEmailSubmissions({ force: true });

    expect(server.calls('EmailSubmission/query').map((q) => q.accountId)).toEqual(['account-1', 'team', 'account-1', 'team']);
  });
});

/**
 * Stalwart's encryption at rest (encryptOnAppend) leaves a message marked
 * $draft as it is, and one only moved to Sent too. The submission takes the
 * unencrypted draft and moves it to Sent, so the recipients can read it
 * (#188) and it never stays a draft; once it went, it is imported into Sent
 * once more, stored encrypted, and one copy stays.
 */
describe('the Sent copy under encryption at rest', () => {
  const sentCopies = (server: ReturnType<typeof fakeStalwart>) => [...server.emails.entries()]
    .filter(([, email]) => email.mailboxIds['mb-sent']);
  const sentMessage = (server: ReturnType<typeof fakeStalwart>, id: string, more: { blobId?: string; size?: number; keywords?: Record<string, boolean> } = {}) => {
    server.emails.set(id, {
      accountId: 'account-1', mailboxIds: { 'mb-sent': true }, keywords: { $seen: true },
      blobId: `blob-${id}`, size: 100, messageId: ['moved@example.com'], threadId: 'thread-moved', ...more,
    });
  };

  it('moves a message sent at once to Sent with the submission, then files the encrypted copy in its place on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0', encryptOnAppend: true });

    const result = await send(createClient(), { draftId: 'draft-old-1' });

    const creates = server.calls('EmailSubmission/set').filter((args) => args.create);
    expect(creates).toHaveLength(1);
    expect(creates[0].onSuccessUpdateEmail).toEqual({ '#1': { mailboxIds: { 'mb-sent': true }, 'keywords/$draft': null } });
    // Sent holds one copy, the encrypted import, and the send reports it.
    expect(sentCopies(server).map(([id, email]) => [id, email.blobId])).toEqual([[result.emailId, `encrypted-${result.emailId}`]]);
    expect(server.emails.size).toBe(1);
    expect(result.filingError).toBeUndefined();
    expect(server.submissions.size).toBe(0);
  });

  it('cleans up the sent draft before a page can close during a post-send settings lookup', async () => {
    let submitted = false;
    let closed = false;
    const server = fakeStalwart({
      encryptOnAppend: true,
      dropConnection: (calls) => {
        if (submitted && calls.some(([name]) => name === 'x:AccountSettings/get')) closed = true;
        submitted ||= calls.some(([name, args]) => name === 'EmailSubmission/set' && args.create);
        return closed ? 'before' : undefined;
      },
    });
    server.emails.set('draft-old-1', { accountId: 'account-1', blobId: 'blob-of-draft-old-1', mailboxIds: { 'mb-drafts': true }, keywords: { $draft: true } });

    await send(createClient(), { draftId: 'draft-old-1' });

    expect(server.emails.has('draft-old-1')).toBe(false);
    expect(sentCopies(server)).toHaveLength(1);
  });

  it('leaves no draft and keeps the record when the page closes before the import, for the next prune to file it, on Stalwart 1.0', async () => {
    let pageOpen = false;
    const server = fakeStalwart({
      version: '1.0',
      encryptOnAppend: true,
      // The page closed once the submission returned: its filing never reaches the server.
      dropConnection: (calls) => (!pageOpen && calls.some(([name]) => name === 'Mailbox/get') && calls.some(([name]) => name === 'Email/get') ? 'before' : undefined),
    });
    server.emails.set('draft-old-1', { accountId: 'account-1', blobId: 'blob-of-draft-old-1', mailboxIds: { 'mb-drafts': true }, keywords: { $draft: true } });

    const result = await send(createClient(), { draftId: 'draft-old-1' });

    // In Sent, and no draft left of it, so nothing can send it a second time.
    expect(server.emails.get(result.emailId!)).toMatchObject({ mailboxIds: { 'mb-sent': true }, keywords: { $seen: true } });
    expect([...server.emails.values()].filter((email) => email.keywords?.$draft)).toEqual([]);
    expect(server.submissions.has(result.emailSubmissionId!)).toBe(true);

    // Delivered, and the next page prunes a while later.
    pageOpen = true;
    Object.assign(server.submissions.get(result.emailSubmissionId!)!, { queued: false, sendAt: utcDate(Date.now() - HOUR) });
    await createClient().pruneEmailSubmissions({ force: true });

    expect(server.emails.has(result.emailId!)).toBe(false);
    expect(sentCopies(server).map(([, email]) => email.blobId)).toEqual([expect.stringMatching(/^encrypted-/)]);
    expect(server.calls('EmailSubmission/set').filter((args) => args.create)).toHaveLength(1);
    expect(server.submissions.size).toBe(0);
  });

  it('files a message once when two tabs prune at the same moment on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0', encryptOnAppend: true });
    sentMessage(server, 'moved');
    server.add({ accountId: 'account-1', id: 'sent', emailId: 'moved', sendAt: utcDate(Date.now() - HOUR) });

    await Promise.all([createClient(), createClient()].map((tab) => tab.pruneEmailSubmissions({ force: true })));

    // Without a lock between them, as on two devices: both kept the same copy.
    expect(server.calls('Email/import').length).toBeGreaterThan(0);
    expect(sentCopies(server).map(([, email]) => email.blobId)).toEqual([expect.stringMatching(/^encrypted-/)]);
    expect(server.submissions.size).toBe(0);
  });

  it('keeps one copy when another device finishes filing before our import arrives', async () => {
    const server = fakeStalwart({ encryptOnAppend: true });
    sentMessage(server, 'moved');
    server.add({ accountId: 'account-1', id: 'sent', emailId: 'moved', sendAt: utcDate(Date.now() - HOUR) });
    const request = vi.mocked(fetch).getMockImplementation()!;
    let delayed = false;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      const { methodCalls } = JSON.parse(init!.body as string) as { methodCalls: MethodCall[] };
      if (!delayed && methodCalls.some(([method]) => method === 'Email/import')) {
        delayed = true;
        await createClient().pruneEmailSubmissions({ force: true });
      }
      return request(url, init);
    });

    await createClient().pruneEmailSubmissions({ force: true });

    expect(delayed).toBe(true);
    expect(outcome(server)).toMatchObject({ submitted: 0, inSent: ['encrypted'], drafts: 0 });
    expect(server.submissions.size).toBe(0);
  });

  it('drops the copy a page imported before it closed, at the next prune, on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0', encryptOnAppend: true });
    sentMessage(server, 'moved');
    sentMessage(server, 'left', { blobId: 'encrypted-left', size: 1000, keywords: { $seen: true, '$bulwark-filing-moved': true } });
    server.add({ accountId: 'account-1', id: 'sent', emailId: 'moved', sendAt: utcDate(Date.now() - HOUR) });

    await createClient().pruneEmailSubmissions({ force: true });

    expect(server.emails.has('moved')).toBe(false);
    expect(sentCopies(server).map(([, email]) => email.blobId)).toEqual([expect.stringMatching(/^encrypted-/)]);
    expect(server.submissions.size).toBe(0);
  });

  it('files a send held for Undo once it went, and nothing for one undone, on Stalwart 1.0', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    const server = fakeStalwart({ version: '1.0', encryptOnAppend: true });
    const client = createClient();

    const undone = await send(client, { delayedUntil: undoDelayUntil(5) });
    await client.cancelEmailSubmission(undone.emailSubmissionId!, 'account-1');
    const result = await send(client, { delayedUntil: undoDelayUntil(5) });

    // While held it is the message Undo puts back in Drafts: moved, not imported.
    await vi.advanceTimersByTimeAsync(4_000);
    expect(server.calls('Email/import')).toEqual([]);

    server.submissions.get(result.emailSubmissionId!)!.queued = false;
    await vi.advanceTimersByTimeAsync(80_000);

    // One import: the released send's. The undone one stays as Undo left it.
    expect(server.calls('Email/import')).toHaveLength(1);
    expect(server.emails.has(undone.emailId!)).toBe(true);
    expect(server.emails.has(result.emailId!)).toBe(false);
    expect(sentCopies(server).filter(([id]) => id !== undone.emailId).map(([, email]) => email.blobId)).toEqual([expect.stringMatching(/^encrypted-/)]);
    expect(server.submissions.size).toBe(0);
  });

  it('keeps the original of a released send when the server stored the import unchanged on Stalwart 1.0', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    const server = fakeStalwart({ version: '1.0', uploadSetting: 'on' });

    const result = await send(createClient(), { delayedUntil: undoDelayUntil(5) });
    server.submissions.get(result.emailSubmissionId!)!.queued = false;
    await vi.advanceTimersByTimeAsync(10_000);

    expect(server.calls('Email/import')).toHaveLength(1);
    expect(sentCopies(server).map(([id]) => id)).toEqual([result.emailId]);
  });

  it('files a scheduled send that went out at the next prune on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0', encryptOnAppend: true });
    const client = createClient();
    const result = await send(client, { delayedUntil: new Date(Date.now() + 2 * HOUR).toISOString() });
    const record = server.submissions.get(result.emailSubmissionId!)!;
    record.queued = false;
    record.sendAt = utcDate(Date.now() - HOUR);

    await client.pruneEmailSubmissions({ force: true });

    expect(server.emails.has(result.emailId!)).toBe(false);
    expect(sentCopies(server).map(([, email]) => email.blobId)).toEqual([expect.stringMatching(/^encrypted-/)]);
    expect(server.submissions.size).toBe(0);
  });

  it('files a sent message its move left a draft, and leaves pending and canceled sends alone, when pruning on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0', encryptOnAppend: true });
    server.emails.set('lost', { accountId: 'account-1', mailboxIds: { 'mb-drafts': true }, keywords: { $seen: true, $draft: true }, blobId: 'blob-lost', size: 100 });
    server.emails.set('held', { accountId: 'account-1', mailboxIds: { 'mb-sent': true }, keywords: { $seen: true }, blobId: 'blob-held', size: 100 });
    server.emails.set('undone', { accountId: 'account-1', mailboxIds: { 'mb-drafts': true }, keywords: { $seen: true, $draft: true }, blobId: 'blob-undone', size: 100 });
    server.add({ accountId: 'account-1', id: 'sent', emailId: 'lost', sendAt: utcDate(Date.now() - HOUR) });
    server.add({ accountId: 'account-1', id: 'retrying', emailId: 'held', sendAt: utcDate(Date.now() - HOUR), queued: true });
    server.add({ accountId: 'account-1', id: 'canceled', emailId: 'undone', sendAt: utcDate(Date.now() + HOUR), canceled: true });

    await createClient().pruneEmailSubmissions({ force: true });

    expect(server.calls('Email/import')).toEqual([{
      accountId: 'account-1',
      ifInState: expect.any(String),
      emails: { sent0: { blobId: 'blob-lost', mailboxIds: { 'mb-sent': true }, keywords: { $seen: true, '$bulwark-filing-lost': true }, receivedAt: undefined } },
    }]);
    expect(server.emails.has('lost')).toBe(false);
    expect([...server.emails.keys()].sort()).toEqual(['held', 'imported-1', 'undone']);
    expect([...server.submissions.keys()]).toEqual(['retrying']);
  });

  it('moves a raw message sent at once to Sent with the submission, then files the encrypted copy on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0', encryptOnAppend: true });
    const client = createClient();
    vi.spyOn(client, 'uploadBlob').mockResolvedValue({ blobId: 'blob-raw', size: 10, type: 'message/rfc822' });

    const result = await client.sendRawEmail(new Blob(['raw']), 'identity-1', 'mb-sent', 'mb-drafts');

    expect(server.calls('EmailSubmission/set').find((args) => args.create)?.onSuccessUpdateEmail).toBeDefined();
    expect(server.calls('Email/import').at(-1)).toEqual({
      accountId: 'account-1',
      ifInState: expect.any(String),
      emails: { sent0: { blobId: 'blob-raw', mailboxIds: { 'mb-sent': true }, keywords: expect.objectContaining({ $seen: true }), receivedAt: undefined } },
    });
    expect(sentCopies(server).map(([id, email]) => [id, email.blobId])).toEqual([[result.emailId, `encrypted-${result.emailId}`]]);
    expect(server.emails.size).toBe(1);
    expect(server.submissions.size).toBe(0);
  });

  it('submits a read receipt from Drafts, then files its encrypted copy in Sent on Stalwart 1.0', async () => {
    const server = fakeStalwart({ version: '1.0', encryptOnAppend: true });
    const client = createClient();
    vi.spyOn(client, 'uploadBlob').mockResolvedValue({ blobId: 'blob-mdn', size: 10, type: 'message/rfc822' });
    vi.spyOn(client, 'getMailboxes').mockResolvedValue([
      { id: 'mb-drafts', name: 'Drafts', role: 'drafts' },
      { id: 'mb-sent', name: 'Sent', role: 'sent' },
    ] as never);

    await client.sendReadReceipt({ to: 'sender@example.net', fromEmail: 'user@example.com', identityId: 'identity-1', originalMessageId: 'orig@example.net' });

    const imports = server.calls('Email/import').map((args) => Object.values(args.emails as Record<string, { mailboxIds: Record<string, boolean>; keywords: Record<string, boolean> }>)[0]);
    expect(imports).toEqual([
      expect.objectContaining({ mailboxIds: { 'mb-drafts': true }, keywords: { $seen: true, $draft: true } }),
      expect.objectContaining({ mailboxIds: { 'mb-sent': true }, keywords: expect.objectContaining({ $seen: true }) }),
    ]);
    expect(server.calls('EmailSubmission/set').find((args) => args.create)?.onSuccessUpdateEmail).toBeDefined();
    expect(sentCopies(server).map(([, email]) => email.blobId)).toEqual([expect.stringMatching(/^encrypted-/)]);
    expect(server.emails.size).toBe(1);
    expect(server.submissions.size).toBe(0);
  });

  /** The message each path sent: how often it was submitted, and what is left of it. */
  const outcome = (server: ReturnType<typeof fakeStalwart>) => ({
    submitted: server.calls('EmailSubmission/set').filter((args) => args.create).length,
    imported: server.calls('Email/import').length,
    inSent: sentCopies(server).map(([, email]) => (email.blobId?.startsWith('encrypted-') ? 'encrypted' : 'readable')),
    drafts: [...server.emails.values()].filter((email) => email.keywords?.$draft).length,
  });
  /** Every record went out a while ago, and the next page prunes. */
  const pruneLater = async (server: ReturnType<typeof fakeStalwart>) => {
    for (const record of server.submissions.values()) Object.assign(record, { queued: false, sendAt: utcDate(Date.now() - HOUR) });
    await createClient().pruneEmailSubmissions({ force: true });
  };

  it.each([
    ['is off', {}],
    ['can\'t be read', { uploadSetting: 'refused' as const }],
  ])('files nothing a second time when the setting %s', async (_name, options) => {
    const server = fakeStalwart({ version: '1.0', ...options });
    const client = createClient();

    await send(client);
    await send(client);
    await pruneLater(server);

    expect(outcome(server)).toEqual({ submitted: 2, imported: 0, inSent: ['readable', 'readable'], drafts: 0 });
    expect(server.submissions.size).toBe(0);
    expect(server.calls('x:AccountSettings/get')).toHaveLength(2);
  });

  it.each([
    ['the submission, which the server ran', 'EmailSubmission/set', 'after'],
    ['the encryption setting', 'x:AccountSettings/get', 'before'],
    ['the look at the message', 'Mailbox/get', 'before'],
    ['the import, before the server saw it', 'Email/import', 'before'],
    ['the import, which the server ran', 'Email/import', 'after'],
    ['reading the copies back', 'Email/query', 'before'],
    ['removing the readable copy', 'Email/set', 'before'],
  ] as const)('ends with one submission and one encrypted copy when the connection drops at %s', async (_name, method, when) => {
    let submitted = false;
    let dropped = false;
    const server = fakeStalwart({
      version: '1.0',
      encryptOnAppend: true,
      dropConnection: (calls) => {
        const names = calls.map(([name]) => name);
        const submits = names.includes('EmailSubmission/set');
        const hit = !dropped && names.includes(method) && (method === 'EmailSubmission/set' ? submits : submitted)
          && (method !== 'Email/query' || !names.includes('Mailbox/get'));
        submitted ||= submits;
        dropped ||= hit;
        return hit ? when : undefined;
      },
    });

    await send(createClient()).catch((error: Error) => expect(error.name).toBe('SendUnconfirmedError'));
    expect(dropped).toBe(true);
    // Never a draft again, so nothing can send it twice.
    expect(outcome(server)).toMatchObject({ submitted: 1, drafts: 0 });

    await pruneLater(server);
    expect(outcome(server)).toMatchObject({ submitted: 1, inSent: ['encrypted'], drafts: 0 });
    expect(server.submissions.size).toBe(0);
  });

  it('honours encryption turned on after the previous send in the same tab', async () => {
    const options: FakeOptions = {};
    const server = fakeStalwart(options);
    const client = createClient();

    await send(client);
    options.encryptOnAppend = true;
    await send(client);

    expect(outcome(server)).toEqual({ submitted: 2, imported: 1, inSent: ['readable', 'encrypted'], drafts: 0 });
    expect(server.calls('x:AccountSettings/get')).toHaveLength(2);
  });

  it('waits for the setting after a temporary server failure', async () => {
    let unavailable = true;
    const server = fakeStalwart({
      encryptOnAppend: true,
      intercept: ([name, , callId]) => {
        if (unavailable && name === 'x:AccountSettings/get') return [['error', { type: 'serverFail' }, callId]];
      },
    });

    await send(createClient());
    await pruneLater(server);
    unavailable = false;
    await pruneLater(server);

    expect(outcome(server)).toEqual({ submitted: 1, imported: 1, inSent: ['encrypted'], drafts: 0 });
    expect(server.submissions.size).toBe(0);
  });

  it('frees the other submission slots when one import in the batch fails', async () => {
    const server = fakeStalwart({ encryptOnAppend: true });
    sentMessage(server, 'good');
    sentMessage(server, 'bad', { blobId: undefined });
    for (const id of ['good', 'bad']) {
      server.add({ accountId: 'account-1', id, emailId: id, sendAt: utcDate(Date.now() - HOUR) });
    }

    await pruneLater(server);

    expect([...server.submissions.keys()]).toEqual(['bad']);
    expect(outcome(server).inSent.sort()).toEqual(['encrypted', 'readable']);
  });

  it('leaves the readable message and frees the slot after three refused imports across pages', async () => {
    const server = fakeStalwart({ encryptOnAppend: true, importError: { type: 'overQuota' } });
    const sent = await send(createClient());
    await pruneLater(server);
    expect(server.submissions.size).toBe(1);

    await pruneLater(server);

    expect(server.submissions.size).toBe(0);
    expect(outcome(server)).toEqual({ submitted: 1, imported: 3, inSent: ['readable'], drafts: 0 });
    expect(server.emails.get(sent.emailId!)?.keywords).toEqual({ $seen: true });
  });

  it('moves a delivered draft to Sent even if all three imports fail', async () => {
    const server = fakeStalwart({ encryptOnAppend: true, importError: { type: 'overQuota' } });
    server.emails.set('lost', { accountId: 'account-1', mailboxIds: { 'mb-drafts': true }, keywords: { $seen: true, $draft: true }, blobId: 'blob-lost', size: 100 });
    server.add({ accountId: 'account-1', id: 'sent', emailId: 'lost' });

    for (let attempt = 0; attempt < 3; attempt++) await pruneLater(server);

    expect(outcome(server)).toEqual({ submitted: 0, imported: 3, inSent: ['readable'], drafts: 0 });
    expect(server.submissions.size).toBe(0);
  });

  it('finishes filing after the mailbox has room for the import again', async () => {
    const options: FakeOptions = { encryptOnAppend: true, importError: { type: 'overQuota' } };
    const server = fakeStalwart(options);

    await send(createClient());
    expect(outcome(server)).toMatchObject({ submitted: 1, inSent: ['readable'], drafts: 0 });
    await pruneLater(server);
    options.importError = undefined;
    await pruneLater(server);

    expect(outcome(server)).toMatchObject({ submitted: 1, inSent: ['encrypted'], drafts: 0 });
    expect(server.submissions.size).toBe(0);
  });

  it('retries a refused removal without importing or submitting again', async () => {
    let refuse = true;
    const server = fakeStalwart({
      encryptOnAppend: true,
      intercept: ([name, args, callId]) => {
        if (refuse && name === 'Email/set' && args.destroy) {
          const id = (args.destroy as string[])[0];
          return [[name, { notDestroyed: { [id]: { type: 'serverFail' } } }, callId]];
        }
      },
    });

    await send(createClient());
    expect(sentCopies(server)).toHaveLength(2);
    refuse = false;
    await pruneLater(server);

    expect(outcome(server)).toEqual({ submitted: 1, imported: 1, inSent: ['encrypted'], drafts: 0 });
    expect(server.submissions.size).toBe(0);
  });

  it('removes marked duplicates before clearing the mark after a partial destroy', async () => {
    let refuse = true;
    const server = fakeStalwart({
      encryptOnAppend: true,
      refuseEmailDestroy: (id) => refuse && id === 'second' ? { type: 'serverFail' } : undefined,
    });
    sentMessage(server, 'moved');
    for (const id of ['first', 'second']) {
      sentMessage(server, id, { blobId: 'encrypted-' + id, size: 1000, keywords: { $seen: true, '$bulwark-filing-moved': true } });
    }
    server.add({ accountId: 'account-1', id: 'sent', emailId: 'moved', sendAt: utcDate(Date.now() - HOUR) });

    await pruneLater(server);
    expect(server.emails.has('moved')).toBe(false);
    expect(sentCopies(server)).toHaveLength(2);
    refuse = false;
    await pruneLater(server);

    expect(sentCopies(server).map(([id, email]) => [id, email.keywords])).toEqual([['first', { $seen: true }]]);
    expect(server.submissions.size).toBe(0);
  });

  it('clears the filing keyword after the page closed just after removing the original', async () => {
    let closed = true;
    const server = fakeStalwart({
      encryptOnAppend: true,
      dropConnection: (calls) => closed && calls.some(([name, args]) => name === 'Email/set' && args.update) ? 'before' : undefined,
    });

    await send(createClient());
    expect(server.submissions.size).toBe(1);
    closed = false;
    await pruneLater(server);

    expect(sentCopies(server).map(([, email]) => email.keywords)).toEqual([{ $seen: true }]);
    expect(outcome(server)).toEqual({ submitted: 1, imported: 1, inSent: ['encrypted'], drafts: 0 });
    expect(server.submissions.size).toBe(0);
  });

  it('keeps both sends when different messages share a Message-ID', async () => {
    const server = fakeStalwart({ encryptOnAppend: true });
    sentMessage(server, 'first');
    sentMessage(server, 'second', { size: 130 });
    for (const id of ['first', 'second']) {
      server.add({ accountId: 'account-1', id: 'submission-' + id, emailId: id, sendAt: utcDate(Date.now() - HOUR) });
    }

    await createClient().pruneEmailSubmissions({ force: true });

    expect(sentCopies(server).map(([, email]) => email.size).sort()).toEqual([1000, 1030]);
    for (const [, email] of sentCopies(server)) expect(email.keywords).toEqual({ $seen: true });
    expect(server.submissions.size).toBe(0);
  });

  it('takes the copy a closed page left instead of importing the message again', async () => {
    const server = fakeStalwart({ version: '1.0', encryptOnAppend: true });
    sentMessage(server, 'moved');
    sentMessage(server, 'left', { blobId: 'encrypted-left', size: 1000, keywords: { $seen: true, '$bulwark-filing-moved': true } });
    server.add({ accountId: 'account-1', id: 'sent', emailId: 'moved', sendAt: utcDate(Date.now() - HOUR) });

    await createClient().pruneEmailSubmissions({ force: true });

    expect(server.calls('Email/import')).toEqual([]);
    expect(sentCopies(server).map(([id]) => id)).toEqual(['left']);
  });

  describe('with two tabs of one browser', () => {
    /** navigator.locks for one lock name at a time, in the order they ask. */
    function stubLocks() {
      const waiting = new Map<string, Promise<unknown>>();
      const names: string[] = [];
      vi.stubGlobal('navigator', Object.assign(Object.create(navigator), {
        locks: {
          request: (name: string, options: { signal?: AbortSignal }, run: () => Promise<unknown>) => {
            names.push(name);
            const before = waiting.get(name) ?? Promise.resolve();
            const turn = new Promise<void>((resolve, reject) => {
              void before.then(() => resolve(), () => resolve());
              options.signal?.addEventListener('abort', () => reject(options.signal!.reason as Error));
            }).then(run);
            waiting.set(name, turn);
            return turn;
          },
        },
      }));
      return { names, hold: (name: string) => waiting.set(name, new Promise(() => {})) };
    }
    afterEach(() => vi.unstubAllGlobals());

    it('imports the message once, so a tab that closes leaves no second copy', async () => {
      const { names } = stubLocks();
      const server = fakeStalwart({ version: '1.0', encryptOnAppend: true });
      sentMessage(server, 'moved');
      server.add({ accountId: 'account-1', id: 'sent', emailId: 'moved', sendAt: utcDate(Date.now() - HOUR) });

      await Promise.all([createClient(), createClient()].map((tab) => tab.pruneEmailSubmissions({ force: true })));

      expect(names).toHaveLength(2);
      expect(outcome(server)).toEqual({ submitted: 0, imported: 1, inSent: ['encrypted'], drafts: 0 });
    });

    it('does not hold up a send behind a frozen tab, and leaves the filing to the next prune', async () => {
      const locks = stubLocks();
      locks.hold('bulwark-sent-filing:account-1');
      vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(new DOMException('waited too long', 'TimeoutError')), 5);
        return controller.signal;
      });
      const server = fakeStalwart({ version: '1.0', encryptOnAppend: true });

      const result = await send(createClient());

      expect(result.scheduled).toBe(false);
      expect(outcome(server)).toEqual({ submitted: 1, imported: 0, inSent: ['readable'], drafts: 0 });
      expect(server.submissions.size).toBe(1);

      vi.unstubAllGlobals();
      await pruneLater(server);
      expect(outcome(server)).toEqual({ submitted: 1, imported: 1, inSent: ['encrypted'], drafts: 0 });
    });
  });

  it('sends and files nothing for an invitation, which the mail server sends itself', async () => {
    const server = fakeStalwart({
      version: '1.0', encryptOnAppend: true,
      intercept: ([name, args, callId]) => {
        if (name === 'CalendarEvent/set') return [[name, { accountId: args.accountId, created: { 'new-event': { id: 'event-1' } } }, callId]];
        if (name === 'CalendarEvent/get') return [[name, { accountId: args.accountId, list: [{ id: 'event-1', title: 'Planning', start: '2026-12-29T10:00:00', calendarIds: { 'cal-1': true } }], notFound: [] }, callId]];
        return undefined;
      },
    });

    await createClient().createCalendarEvent({
      title: 'Planning', start: '2026-12-29T10:00:00', duration: 'PT1H', calendarIds: { 'cal-1': true },
      participants: { guest: { '@type': 'Participant', email: 'bob@example.net', roles: { attendee: true } } },
    } as never, true);

    expect(server.calls('CalendarEvent/set')[0]).toMatchObject({ sendSchedulingMessages: true });
    expect(outcome(server)).toEqual({ submitted: 0, imported: 0, inSent: [], drafts: 0 });
  });
});
