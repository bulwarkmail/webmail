import { logger } from '@/lib/logger';
import { verifyLicense, extractLicenseText } from './key';
import { requestActivation, requestSupport, requestSync, type SupportRequest } from './client';
import { buildReport } from './report';
import { effectiveSync, ensureInstallationId, loadState, updateState } from './state';
import type { License, LicenseVerifyFailure } from './types';

// Installing, removing and renewing the licence. Every licence text, whether
// uploaded, fetched with an activation code or handed back by a sync, goes
// through verifyLicense before it is stored.

export type InstallResult =
  | { ok: true; license: License; testKey: boolean }
  | { ok: false; error: string; reason?: LicenseVerifyFailure; status?: number };

const VERIFY_ERRORS: Record<LicenseVerifyFailure, string> = {
  format: 'This is not a Bulwark licence.',
  'too-long': 'This file is longer than a Bulwark licence can be. Upload the licence file as you downloaded it.',
  'bwl1-retired': 'This licence file is in a format this version of Bulwark no longer accepts. Download the current licence file from the licence portal and upload it.',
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

/** Fetch the licence for an activation code from the shop and store it. */
export async function activateWithCode(code: string): Promise<InstallResult> {
  const sync = await effectiveSync();
  if (!sync.enabled && sync.source !== 'file') {
    return { ok: false, error: 'This server does not contact the licence server. Upload the licence file instead.' };
  }
  const answer = await requestActivation(code, await ensureInstallationId());
  if (!answer.ok) return { ok: false, error: answer.error, status: answer.status };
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
/** Shown on the admin page as the reason the last sync failed. */
export const OLDER_FORMAT_ERROR = 'The licence server offered the renewed licence only in the format for older versions of Bulwark, so the installed licence was kept. '
  + 'It renews once the licence server offers the current format again. To renew now, download the licence file for older versions from the licence portal and upload it.';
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
  const current = await verifyLicense(state.license);
  if (!current.ok) return { ok: false, error: 'the installed licence does not verify' };

  const now = new Date().toISOString();
  let answer: Awaited<ReturnType<typeof requestSync>>;
  try {
    answer = await requestSync(state.license, await ensureInstallationId(), await buildReport());
  } catch (err) {
    answer = { ok: false, error: err instanceof Error ? err.message : String(err) };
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

  let renewedText: string | null = null;
  let olderFormat = false;
  if (answer.license && extractLicenseText(answer.license) !== state.license) {
    const fresh = await verifyLicense(answer.license);
    const usable = fresh.ok
      && fresh.license.id === current.license.id
      && Date.parse(fresh.license.issuedAt) >= Date.parse(current.license.issuedAt);
    // A post-quantum (BWL2) licence is never swapped back for an Ed25519-only (BWL1) one. That is
    // kept, but not silently: the sync counts as failed and the admin page says what to do.
    olderFormat = usable && state.license.startsWith('BWL2.') && !extractLicenseText(answer.license).startsWith('BWL2.');
    if (usable && !olderFormat) {
      renewedText = extractLicenseText(answer.license);
    } else {
      logger.warn('license: the licence server sent a licence that was not taken', {
        reason: !fresh.ok ? fresh.reason : olderFormat ? 'BWL1 in place of BWL2' : 'other licence or older',
      });
    }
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
    next.lastSyncOk = !olderFormat;
    next.lastSyncError = olderFormat ? OLDER_FORMAT_ERROR : null;
  });
  if (olderFormat) return { ok: false, error: OLDER_FORMAT_ERROR };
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
