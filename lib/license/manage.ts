import { logger } from '@/lib/logger';
import { verifyLicense, extractLicenseText } from './key';
import { requestActivation, requestSupport, requestSync, type ClientFailure, type SupportRequest } from './client';
import { buildReport } from './report';
import { effectiveSync, ensureInstallationId, loadState, updateState } from './state';
import type { License, LicenseSummary, LicenseVerifyFailure } from './types';
import { errorMessage } from '@/lib/error-message';

// Installing, removing and renewing the licence. Every licence text, whether
// uploaded, fetched with an activation code or handed back by a sync, goes
// through verifyLicense before it is stored.

export type InstallResult =
  | { ok: true; license: License; testKey: boolean }
  | { ok: false; error: string; reason?: LicenseVerifyFailure; status?: number };

const VERIFY_ERRORS: Record<LicenseVerifyFailure, string> = {
  format: 'This is not a Bulwark licence.',
  'too-long': 'This file is longer than a Bulwark licence can be. Upload the licence file as you downloaded it.',
  'bwl1-retired': 'This licence file is in a format this version of Bulwark no longer accepts. Sync with the licence server, or download the current licence file from the licence portal and upload it. If the portal offers only the file for older versions, update Bulwark first.',
  'needs-update': 'This licence needs a newer version of Bulwark. Update Bulwark, or download the licence for older versions from the licence portal and upload that one.',
  'unknown-key': 'This licence was signed with a key this version of Bulwark does not know. Update Bulwark and try again.',
  signature: 'The licence is damaged or was changed: its signature does not match.',
  payload: 'The licence could not be read. Update Bulwark and try again.',
};

/** Store an uploaded or pasted licence. Replaces the one installed. */
export async function installLicense(input: string): Promise<InstallResult> {
  const verified = await verifyLicense(input);
  if (!verified.ok) return { ok: false, error: VERIFY_ERRORS[verified.reason], reason: verified.reason };
  const text = extractLicenseText(input);
  const now = new Date().toISOString();
  await ensureInstallationId();
  await updateState((state) => {
    state.license = text;
    state.installedAt = now;
    state.cancelled = false;
    state.renews = false;
    state.notices = [];
    state.lastSyncError = null;
  });
  return { ok: true, license: verified.license, testKey: verified.testKey };
}

/** The licence a code stands for isn't installed yet: the admin is asked first. */
export interface ActivationPending {
  ok: 'ask';
  license: LicenseSummary;
  /** The licence text, when the licence server has used the code up already; null while the code is still good. */
  text: string | null;
}

/** What the admin was shown before saying yes. */
export type ShownLicense = Pick<LicenseSummary, 'id' | 'customer' | 'hosts'>;

export const ACTIVATION_ERRORS = {
  code: 'The licence server does not accept this code: it is wrong, used up or expired. Make a new one in your licence account, or upload the licence file.',
  unreachable: 'The licence server could not be reached, so nothing was installed. Try again later.',
  unreachableAfterYes: 'The licence server could not be reached, so nothing was installed. Try the code again; if it is then refused, upload the licence file from your licence account.',
  changed: 'The licence for this code is not the one you were shown, so nothing was installed. The code is still good: try it again.',
  otherArrived: 'The licence server sent another licence than the one it showed, so nothing was installed. The code is used up: upload the licence file from your licence account.',
} as const;

function sameLicense(a: ShownLicense, b: ShownLicense): boolean {
  return a.id === b.id && a.customer.trim() === b.customer.trim() && JSON.stringify(a.hosts) === JSON.stringify(b.hosts);
}

function activationFailure(failure: ClientFailure, unreachable: string): InstallResult {
  const error = failure.status === undefined ? `${unreachable} (${failure.error})` : failure.status === 404 ? ACTIVATION_ERRORS.code : failure.error;
  return { ok: false, error, status: failure.status };
}

/**
 * Fetch the licence for an activation code from the shop and store it, when
 * `mayInstall` says so. The licence server is first asked whose licence it is,
 * and the code is used up only after that. A server that can't answer this
 * uses the code up at once; its licence is then handed back to be installed
 * later. `shown` is what the admin said yes to.
 */
export async function activateWithCode(
  code: string,
  mayInstall: (license: LicenseSummary) => Promise<boolean>,
  shown?: ShownLicense,
): Promise<InstallResult | ActivationPending> {
  const sync = await effectiveSync();
  if (!sync.enabled && sync.source !== 'file') {
    return { ok: false, error: 'This server does not contact the licence server. Upload the licence file instead.' };
  }
  const installationId = await ensureInstallationId();
  const first = await requestActivation(code, installationId, { preview: true });
  if (!first.ok) return activationFailure(first, ACTIVATION_ERRORS.unreachable);

  if ('license' in first) {
    const verified = await verifyLicense(first.license);
    if (!verified.ok) return installLicense(first.license);
    if (shown && !sameLicense(shown, verified.license)) return { ok: false, error: ACTIVATION_ERRORS.otherArrived };
    if (!(await mayInstall(verified.license))) return { ok: 'ask', license: verified.license, text: first.license };
    return installLicense(first.license);
  }

  if (shown && !sameLicense(shown, first.preview)) return { ok: false, error: ACTIVATION_ERRORS.changed };
  if (!(await mayInstall(first.preview))) return { ok: 'ask', license: first.preview, text: null };
  const answer = await requestActivation(code, installationId);
  if (!answer.ok) return activationFailure(answer, ACTIVATION_ERRORS.unreachableAfterYes);
  if (!('license' in answer)) return { ok: false, error: 'malformed answer' };
  const verified = await verifyLicense(answer.license);
  if (verified.ok && !sameLicense(first.preview, verified.license)) return { ok: false, error: ACTIVATION_ERRORS.otherArrived };
  return installLicense(answer.license);
}

export async function removeLicense(): Promise<void> {
  await updateState((state) => {
    state.license = null;
    state.installedAt = null;
    state.cancelled = false;
    state.renews = false;
    state.notices = [];
    state.lastSyncAt = null;
    state.lastSyncOk = null;
    state.lastSyncError = null;
  });
}

export const SYNC_OFF_ERROR = 'sync is off';
/**
 * Shown on the admin page as the reason the last sync failed, when the licence server offered
 * only BWL1 for an installed BWL2. The server says why (`bwl1_reason`), so the text says what helps.
 */
export const OLDER_FORMAT_ERRORS = {
  /** The server's post-quantum key can't be used right now. */
  degraded: 'The licence server can\'t sign licences in the current format right now and offered only the format for older versions of Bulwark, so the installed licence was kept. '
    + 'It renews once the licence server is fixed. To renew now, download the licence file for older versions from the licence portal and upload it.',
  /** The server no longer signs with any key this version knows. */
  'key-retired': 'The licence server no longer signs licences with a key this version of Bulwark knows, so the installed licence was kept. Update Bulwark to renew it.',
  unknown: 'The licence server offered the renewed licence only in the format for older versions of Bulwark, so the installed licence was kept. '
    + 'It renews once the licence server offers the current format again, or after an update of Bulwark. To renew now, download the licence file for older versions from the licence portal and upload it.',
} as const;

/** Shown when the installed licence is past the BWL1 cut-off and the sync brought no replacement. */
export const RETIRED_NOT_REPLACED = {
  degraded: 'The installed licence is in a format this version of Bulwark no longer accepts, and the licence server can\'t make the current format right now. '
    + 'The next sync after the licence server is fixed brings it. Until then nothing is switched off.',
  other: 'The installed licence is in a format this version of Bulwark no longer accepts, and the licence server sent no licence in the current format. '
    + 'Download the current licence file from the licence portal and upload it. If the portal offers only the file for older versions, update Bulwark first.',
} as const;

/** Shown when the licence server sent a renewed licence this server didn't take. */
export function refusedRenewalError(reason: LicenseVerifyFailure | 'other'): string {
  const why = reason === 'other' ? 'It is for another licence or older than the installed one.' : VERIFY_ERRORS[reason];
  return `The licence server sent a renewed licence that this server refused, so the installed licence was kept. ${why}`;
}
export const NO_LICENSE_ERROR = 'no licence';

/**
 * One exchange with the licence server: report usage, take a renewed
 * licence and the current notices. A renewed licence replaces the installed
 * one only when it verifies, is for the same licence id and is not older.
 */
export async function syncOnce(opts?: { reason?: string }): Promise<{ ok: boolean; renewed?: boolean; error?: string }> {
  const state = await loadState();
  if (!state.license) return { ok: false, error: NO_LICENSE_ERROR };
  if (!(await effectiveSync(state)).enabled) return { ok: false, error: SYNC_OFF_ERROR };
  // Past the BWL1 cut-off the installed licence still identifies the installation: the sync brings its BWL2.
  const current = await verifyLicense(state.license, { bwl1AcceptedUntil: null });
  if (!current.ok) return { ok: false, error: 'the installed licence does not verify' };

  const now = new Date().toISOString();
  let answer: Awaited<ReturnType<typeof requestSync>>;
  try {
    answer = await requestSync(state.license, await ensureInstallationId(), await buildReport());
  } catch (err) {
    answer = { ok: false, error: errorMessage(err) };
  }

  if (!answer.ok) {
    const error = answer.error;
    await updateState((next) => {
      next.lastSyncAt = now;
      next.lastSyncOk = false;
      next.lastSyncError = error;
    });
    logger.info('license: sync failed', { error, reason: opts?.reason ?? 'scheduled' });
    return { ok: false, error };
  }

  // A renewal that isn't taken is never a silent success: the sync counts as failed and says why.
  let renewedText: string | null = null;
  let refused: string | null = null;
  if (answer.license && extractLicenseText(answer.license) !== state.license) {
    const fresh = await verifyLicense(answer.license);
    const usable = fresh.ok
      && fresh.license.id === current.license.id
      && Date.parse(fresh.license.issuedAt) >= Date.parse(current.license.issuedAt);
    // A post-quantum (BWL2) licence is never swapped back for an Ed25519-only (BWL1) one.
    const olderFormat = usable && state.license.startsWith('BWL2.') && !extractLicenseText(answer.license).startsWith('BWL2.');
    if (usable && !olderFormat) {
      renewedText = extractLicenseText(answer.license);
    } else {
      refused = olderFormat
        ? OLDER_FORMAT_ERRORS[answer.bwl1Reason ?? 'unknown']
        : refusedRenewalError(fresh.ok ? 'other' : fresh.reason);
      logger.warn('license: the licence server sent a licence that was not taken', {
        reason: !fresh.ok ? fresh.reason : olderFormat ? 'BWL1 in place of BWL2' : 'other licence or older',
      });
    }
  }

  // An installed BWL1 past the cut-off that the answer doesn't replace stays refused for use: say so.
  if (!renewedText && !refused) {
    const inUse = await verifyLicense(state.license);
    if (!inUse.ok && inUse.reason === 'bwl1-retired') refused = answer.bwl1Reason === 'degraded' ? RETIRED_NOT_REPLACED.degraded : RETIRED_NOT_REPLACED.other;
  }

  const { notices, cancelled, renews } = answer;
  const installed = state.license;
  await updateState((next) => {
    // Only over the licence this sync started from: one installed meanwhile stays.
    if (renewedText && next.license === installed) next.license = renewedText;
    next.notices = notices;
    next.cancelled = cancelled;
    next.renews = renews;
    next.lastSyncAt = now;
    next.lastSyncOk = !refused;
    next.lastSyncError = refused;
  });
  if (refused) return { ok: false, error: refused };
  logger.info('license: synced', { renewed: !!renewedText, reason: opts?.reason ?? 'scheduled' });
  return { ok: true, renewed: !!renewedText };
}

/** Send a support request under the installed licence. Needs the `support` entitlement and a server that may be contacted. */
export async function sendSupportRequest(
  request: Omit<SupportRequest, 'diagnostics'> & { includeDiagnostics: boolean },
): Promise<{ ok: true; reference: string } | { ok: false; error: string; status?: number }> {
  const state = await loadState();
  if (!state.license) return { ok: false, error: NO_LICENSE_ERROR };
  const verified = await verifyLicense(state.license);
  if (!verified.ok || !verified.license.entitlements.includes('support')) {
    return { ok: false, error: 'This licence does not include support.' };
  }
  const sync = await effectiveSync(state);
  if (!sync.enabled && sync.source !== 'file') {
    return { ok: false, error: 'This server does not contact the licence server. Write to the support address from your contract instead.' };
  }
  return requestSupport(state.license, await ensureInstallationId(), {
    subject: request.subject,
    message: request.message,
    replyTo: request.replyTo,
    diagnostics: request.includeDiagnostics ? await buildReport() : null,
  });
}
