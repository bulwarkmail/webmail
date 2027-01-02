/**
 * Web push subscriptions (RFC 8620 section 7.2), with the per-account
 * delivery filter of JMAP Email Push where the server offers it.
 */
import { answerAt } from './calls';
import type { JmapTransport } from './transport';
import { jmapError, jmapSetError, type JmapErrorInfo } from './errors';
import { CORE_CAPABILITY, type JmapResponse } from './protocol';

// draft-ietf-jmap-emailpush EmailPushConfig: the server evaluates `filter`
// against every newly delivered message and only pushes when it matches, so a
// client can keep spam (Junk) out of its push channel server-side. Keyed by
// account id on PushSubscription.emailPush.
export interface EmailPushConfig {
  filter: Record<string, unknown> | null;
  properties: string[];
  urgency?: 'very-low' | 'low' | 'normal' | 'high';
}

export interface PushSubscription {
  id: string;
  deviceClientId: string;
  url: string;
  keys: {
    p256dh: string;
    auth: string;
  } | null;
  expires: string | null;
  types: string[] | null;
  // Only present when the server advertises urn:ietf:params:jmap:emailpush
  // and the property was requested; null when the subscription has no
  // per-account delivery filter.
  emailPush?: Record<string, EmailPushConfig> | null;
}

// PushSubscription accepts a per-account `emailPush` delivery filter.
// Servers without it reject the capability in `using` and
// the `emailPush` property outright, so every push call gates on it.
export const EMAIL_PUSH_CAPABILITY = 'urn:ietf:params:jmap:emailpush';

function pushUsing(withEmailPush: boolean): string[] {
  return withEmailPush ? [CORE_CAPABILITY, EMAIL_PUSH_CAPABILITY] : [CORE_CAPABILITY];
}

// The body of the one PushSubscription call in a response. A method-level
// error throws a plain jmapError: the server refused the whole call, which
// says nothing about any one subscription.
function pushMethodResult<T>(response: JmapResponse, method: string): T {
  const [name, body] = answerAt(response) ?? [];
  if (name !== method) {
    const error = body as JmapErrorInfo | undefined;
    throw jmapError(`${method} failed: ${error?.description || error?.type || 'no response'}`, error);
  }
  return (body ?? {}) as T;
}

export async function listPushSubscriptions(t: JmapTransport): Promise<PushSubscription[]> {
  const emailPush = t.hasCapability(EMAIL_PUSH_CAPABILITY);
  // `emailPush` is not in the server's default property set, so ask for it
  // explicitly - but only where the server knows the property at all.
  const args: Record<string, unknown> = { ids: null };
  if (emailPush) {
    args.properties = ['id', 'deviceClientId', 'verificationCode', 'expires', 'types', 'emailPush'];
  }
  const response = await t.request(
    [['PushSubscription/get', args, '0']],
    pushUsing(emailPush),
  );
  // Throws rather than answering []: to web-push an empty list means "the
  // server dropped our subscription", which forgets a working registration.
  return pushMethodResult<{ list?: PushSubscription[] }>(response, 'PushSubscription/get').list ?? [];
}

export async function createPushSubscription(t: JmapTransport, params: {
  deviceClientId: string;
  url: string;
  types: string[];
  expires?: string;
  emailPush?: Record<string, EmailPushConfig>;
  keys?: { p256dh: string; auth: string };
}): Promise<string> {
  const created: Record<string, unknown> = {
    deviceClientId: params.deviceClientId,
    url: params.url,
    types: params.types,
  };
  if (params.keys) created.keys = { p256dh: params.keys.p256dh, auth: params.keys.auth };
  if (params.expires) created.expires = params.expires;
  const withEmailPush = !!params.emailPush && t.hasCapability(EMAIL_PUSH_CAPABILITY);
  if (withEmailPush) created.emailPush = params.emailPush;

  const response = await t.request(
    [['PushSubscription/set', { create: { new: created } }, '0']],
    pushUsing(withEmailPush),
  );
  const result = pushMethodResult<{
    created?: { new?: { id?: string } };
    notCreated?: { new?: JmapErrorInfo };
  }>(response, 'PushSubscription/set');
  // Stalwart refuses the whole emailPush map as `forbidden` when it names an
  // account the user doesn't own, and answers `overQuota` past its
  // subscription limit (15 per account by default).
  const refused = result.notCreated?.new;
  if (refused) {
    throw jmapSetError(
      `PushSubscription/set create failed: ${refused.description || refused.type || 'unknown error'}`,
      refused,
    );
  }
  const id = result.created?.new?.id;
  if (!id) throw new Error('PushSubscription/set create returned no id');
  return id;
}

export async function verifyPushSubscription(t: JmapTransport, id: string, verificationCode: string): Promise<void> {
  const response = await t.request(
    [['PushSubscription/set', { update: { [id]: { verificationCode } } }, '0']],
    [CORE_CAPABILITY],
  );
  const result = pushMethodResult<{ notUpdated?: Record<string, JmapErrorInfo> }>(
    response,
    'PushSubscription/set',
  );
  const refused = result.notUpdated?.[id];
  if (refused) {
    throw jmapSetError(
      `PushSubscription verification failed: ${refused.description || refused.type || 'unknown error'}`,
      refused,
    );
  }
}

// Throws when the server refuses the update: a jmapSetError with the
// SetError type (`notFound` once the subscription is gone, `forbidden` for
// an emailPush map naming an account the user may not subscribe to), a
// plain error for anything that says nothing about the subscription.
export async function updatePushSubscription(
  t: JmapTransport,
  id: string,
  patch: { expires?: string; types?: string[]; emailPush?: Record<string, EmailPushConfig> | null },
): Promise<void> {
  const withEmailPush = patch.emailPush !== undefined && t.hasCapability(EMAIL_PUSH_CAPABILITY);
  const update: Record<string, unknown> = { ...patch };
  if (!withEmailPush) delete update.emailPush;
  const response = await t.request(
    [['PushSubscription/set', { update: { [id]: update } }, '0']],
    pushUsing(withEmailPush),
  );
  const result = pushMethodResult<{
    updated?: Record<string, unknown> | null;
    notUpdated?: Record<string, JmapErrorInfo>;
  }>(response, 'PushSubscription/set');
  const refused = result.notUpdated?.[id];
  if (refused) {
    throw jmapSetError(
      `PushSubscription/set update failed: ${refused.description || refused.type || 'unknown error'}`,
      refused,
    );
  }
  if (!result.updated || !(id in result.updated)) {
    throw new Error(`PushSubscription/set did not report ${id} as updated`);
  }
}

// Throws when the server keeps the subscription: it would go on pushing
// to a device that turned notifications off. One that is gone already
// (notFound) is what the caller asked for.
export async function destroyPushSubscription(t: JmapTransport, id: string): Promise<void> {
  const response = await t.request(
    [['PushSubscription/set', { destroy: [id] }, '0']],
    [CORE_CAPABILITY],
  );
  const result = pushMethodResult<{ notDestroyed?: Record<string, JmapErrorInfo> | null }>(response, 'PushSubscription/set');
  const refused = result.notDestroyed?.[id];
  if (refused && refused.type !== 'notFound') {
    throw jmapSetError(
      `PushSubscription/set destroy failed: ${refused.description || refused.type || 'unknown error'}`,
      refused,
    );
  }
}
