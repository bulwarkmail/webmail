import { remembered } from '@/lib/remembered';
import type { LicenseRelation } from '@/lib/license-mail';

/**
 * What the licence banner of a message showed last (lib/license-mail.ts):
 * hidden, the sign-in prompt, or the offer with what its text needs. The
 * banner draws it at once while its checks run again, and the fresh result
 * replaces it. It never decides who may install a licence.
 */
export type LicenseBannerOutcome =
  | { phase: 'hidden' }
  | { phase: 'needs-login' }
  | { phase: 'ready'; relation: LicenseRelation; customer: string | null; plan: string | null };

const RELATIONS: readonly LicenseRelation[] = ['none', 'same', 'older', 'different'];

const text = (value: unknown): string | null | undefined =>
  value === null || value === undefined ? null : typeof value === 'string' && value.length <= 200 ? value : undefined;

function parseOutcome(raw: unknown): LicenseBannerOutcome | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  if (value.phase === 'hidden' || value.phase === 'needs-login') return { phase: value.phase };
  if (value.phase !== 'ready' || !RELATIONS.includes(value.relation as LicenseRelation)) return undefined;
  const customer = text(value.customer);
  const plan = text(value.plan);
  if (customer === undefined || plan === undefined) return undefined;
  return { phase: 'ready', relation: value.relation as LicenseRelation, customer, plan };
}

const outcomes = remembered<LicenseBannerOutcome>({
  key: 'bulwark-license-banner-v1',
  max: 50,
  parse: parseOutcome,
});

/** `scope` is the login, `emailKey` the message (emailKeyFor). */
export function rememberedLicenseOutcome(scope: string, emailKey: string): LicenseBannerOutcome | undefined {
  return outcomes.get(scope, emailKey);
}

export function rememberLicenseOutcome(scope: string, emailKey: string, outcome: LicenseBannerOutcome): void {
  outcomes.set(scope, emailKey, outcome);
}
