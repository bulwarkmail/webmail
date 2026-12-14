/**
 * Quotas (RFC 9425): how much of each resource an account uses and may use.
 */
import type { ErrorPolicy, GetResult } from './calls';
import { getObjects } from './methods';
import { MAIL_CAPABILITY, usingCapabilities } from './protocol';
import type { JmapTransport } from './transport';

export const QUOTA_CAPABILITY = 'urn:ietf:params:jmap:quota';

/** A Quota as servers send it; `limit` is the field's name in early drafts. */
export interface JmapQuota {
  resourceType?: string;
  scope?: string;
  types?: string[];
  used?: number;
  hardLimit?: number;
  softLimit?: number | null;
  warnLimit?: number | null;
  limit?: number;
}

/**
 * The account's quotas. A server lists only the quota types of the
 * capabilities named in `using` (RFC 9425, Stalwart 1.2.3+), so the mail one
 * is named: the mail quota, or none.
 */
export function getQuotas<E = GetResult<JmapQuota>>(
  t: JmapTransport,
  accountId: string,
  policy: ErrorPolicy<GetResult<JmapQuota> | E>,
): Promise<GetResult<JmapQuota> | E> {
  return getObjects<JmapQuota, E>(t, 'Quota', { accountId }, usingCapabilities(QUOTA_CAPABILITY, MAIL_CAPABILITY), policy);
}
