/**
 * Sending identities (RFC 8621 section 6) and the vacation response
 * (RFC 8621 section 8).
 */
import type { ErrorPolicy, GetResult, SetResult } from './calls';
import { getObjects, setObjects } from './methods';
import { MAIL_CAPABILITY, SUBMISSION_CAPABILITY, VACATION_CAPABILITY, usingCapabilities } from './protocol';
import { invalidateSieveScriptsCache } from './sieve-script-cache';
import type { JmapTransport } from './transport';

/** An address with an optional display name (RFC 8621 section 4.1.2.3). */
export interface JmapEmailAddress {
  name?: string;
  email: string;
}

export interface JmapIdentity {
  id: string;
  name: string;
  email: string;
  replyTo?: JmapEmailAddress[];
  bcc?: JmapEmailAddress[];
  textSignature?: string;
  htmlSignature?: string;
  mayDelete: boolean;
}

export interface JmapVacationResponse {
  id: string;
  isEnabled: boolean;
  fromDate: string | null;
  toDate: string | null;
  subject: string;
  textBody: string;
  htmlBody: string | null;
}

/** What the singleton reads as before anyone set it: off, and empty. */
export const VACATION_RESPONSE_UNSET: JmapVacationResponse = {
  id: "singleton",
  isEnabled: false,
  fromDate: null,
  toDate: null,
  subject: "",
  textBody: "",
  htmlBody: null,
};

const IDENTITY_USING = usingCapabilities(MAIL_CAPABILITY, SUBMISSION_CAPABILITY);
const VACATION_USING = usingCapabilities(MAIL_CAPABILITY, VACATION_CAPABILITY);

export function getIdentities(t: JmapTransport, accountId: string, policy: ErrorPolicy<GetResult<JmapIdentity>>): Promise<GetResult<JmapIdentity>> {
  return getObjects<JmapIdentity>(t, "Identity", { accountId }, [...IDENTITY_USING], policy);
}

/** Identity/set of `changes` (create, update, destroy). */
export function setIdentities(
  t: JmapTransport,
  accountId: string,
  changes: { create?: Record<string, unknown>; update?: Record<string, unknown>; destroy?: string[] },
  policy: ErrorPolicy<SetResult<JmapIdentity>>,
): Promise<SetResult<JmapIdentity>> {
  return setObjects<JmapIdentity>(t, "Identity", { accountId, ...changes }, [...IDENTITY_USING], policy);
}

export function getVacationResponse(t: JmapTransport, accountId: string, policy: ErrorPolicy<GetResult<JmapVacationResponse>>): Promise<GetResult<JmapVacationResponse>> {
  return getObjects<JmapVacationResponse>(t, "VacationResponse", { accountId, ids: ["singleton"] }, [...VACATION_USING], policy);
}

/** The server may run the auto-reply from a Sieve script of its own, which then becomes the active one. */
export async function setVacationResponse(
  t: JmapTransport,
  accountId: string,
  updates: Partial<JmapVacationResponse>,
  policy: ErrorPolicy<SetResult<JmapVacationResponse>>,
): Promise<SetResult<JmapVacationResponse>> {
  try {
    return await setObjects<JmapVacationResponse>(t, "VacationResponse", { accountId, update: { singleton: updates } }, [...VACATION_USING], policy);
  } finally {
    invalidateSieveScriptsCache(t, accountId);
  }
}
