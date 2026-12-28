import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAuth, getClientIP } from '@/lib/admin/session';
import { auditLog } from '@/lib/admin/audit';
import { pickRequestHost } from '@/lib/admin/domain-branding';
import { logger } from '@/lib/logger';
import { storedDataUnavailableResponse } from '@/lib/stored-data-errors';
import { getLoginCounts } from '@/lib/telemetry/login-tracker';
import { isValidEmail } from '@/lib/validation';
import {
  activateWithCode,
  buildReport,
  daysLeft,
  effectiveSync,
  hasEntitlement,
  installLicense,
  licenseCoversHost,
  licenseServerUrl,
  licenseValidity,
  loadState,
  removeLicense,
  sendSupportRequest,
  syncOnce,
  updateState,
  usersOverSeats,
  verifyLicense,
  type License,
  type LicenseStateFile,
} from '@/lib/license';
import type { ShownLicense } from '@/lib/license/manage';
import { NO_LICENSE_ERROR, SYNC_OFF_ERROR } from '@/lib/license/manage';
import { bwl1CutoffSettingDamaged } from '@/lib/license/key';
import { MAX_LICENSE_TEXT_LENGTH, type LicenseAdminStatus, type LicenseQuestion, type LicenseSummary } from '@/lib/license/types';
import { readJsonBody } from '@/lib/api/json-body';
import { errorMessage } from '@/lib/error-message';
import { jsonError } from '@/lib/api/responses';

// The licence page of the admin panel. A licence is a support subscription:
// nothing here switches a feature on or off. The licence text never leaves
// the server again once it is stored, and never reaches the audit log.

const ACTIVATION_CODE = /^[A-Z0-9][A-Z0-9-]{6,38}[A-Z0-9]$/;
const MAX_SUBJECT = 200;
const MAX_MESSAGE = 10_000;

const NO_SERVER_CONTACT = 'This server does not contact the licence server.';
const SYNC_LOCKED = {
  env: 'The daily sync is switched off by the BULWARK_LICENSE_SYNC environment variable.',
  'no-third-party': 'The daily sync is off while NO_THIRD_PARTY_TRAFFIC is on.',
} as const;

function json(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

/** The installed licence, when it verifies. */
async function installedLicense(state: LicenseStateFile): Promise<{ license: License; testKey: boolean } | null> {
  if (!state.license) return null;
  const verified = await verifyLicense(state.license);
  return verified.ok ? { license: verified.license, testKey: verified.testKey } : null;
}

/** Whose licence an audit entry is about. Never the licence text. */
function who(license: License | null | undefined): Record<string, unknown> {
  return license ? { licenseId: license.id, plan: license.plan, customer: license.customer } : { licenseId: null };
}

function summary({ id, customer, plan, hosts, validUntil }: LicenseSummary): LicenseSummary {
  return { id, customer, plan, hosts, validUntil };
}

/**
 * What the admin has to say yes to before `license` is installed, or null when
 * it can go in: it renews the installed one, it is a first one they uploaded
 * or typed the code of, or they confirmed this id.
 */
async function licenseQuestion(license: LicenseSummary, body: Record<string, unknown>, request: NextRequest): Promise<LicenseQuestion | null> {
  if (body.confirm === license.id) return null;
  const stored = (await loadState()).license;
  // Past the BWL1 cut-off the installed licence still says which one it is.
  const installed = stored ? await verifyLicense(stored, { bwl1AcceptedUntil: null }) : null;
  const current = installed?.ok ? installed.license : null;
  if (current?.id === license.id) return null;
  if (!stored && body.via !== 'link' && body.via !== 'mail') return null;
  return {
    license: summary(license),
    hostCovered: licenseCoversHost(license, pickRequestHost(request)),
    replaces: !!stored,
    current: current && summary(current),
  };
}

/** What an activation request says the admin said yes to. */
function shownLicense({ confirm, shown }: Record<string, unknown>): ShownLicense | undefined {
  const { customer, hosts } = (shown ?? {}) as Record<string, unknown>;
  return typeof confirm === 'string' && typeof customer === 'string' && Array.isArray(hosts)
    ? { id: confirm, customer, hosts: hosts.map(String) }
    : undefined;
}

/** The first exchange with a fresh licence. It may fail (no network, sync off): the licence stays installed. */
async function syncAfterInstall(): Promise<boolean> {
  try {
    return (await syncOnce({ reason: 'installed' })).ok;
  } catch (err) {
    logger.warn('license: first sync failed', { error: errorMessage(err) });
    return false;
  }
}

/**
 * GET /api/admin/license
 * The installed licence, the user count against it, the sync state and what
 * the next sync would report.
 */
export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdminAuth(request);
    if ('error' in auth) return auth.error;

    const state = await loadState();
    const installed = await installedLicense(state);
    // Why a stored licence doesn't verify, for the page: only the cut-off has its own text.
    const invalidReason = state.license && !installed ? await verifyLicense(state.license).then((r) => (r.ok ? null : r.reason)) : null;
    const [counts, sync, reportPreview] = await Promise.all([
      getLoginCounts(),
      effectiveSync(state),
      buildReport(),
    ]);
    const license = installed?.license ?? null;

    const status: LicenseAdminStatus = {
      license: installed && license
        ? {
          ...license,
          validity: licenseValidity(license),
          daysLeft: daysLeft(license),
          testKey: installed.testKey,
          hostCovered: licenseCoversHost(license, pickRequestHost(request)),
          cancelled: state.cancelled,
          // Only while the renewed licence can arrive: with the sync off or failing, the date in the file is what counts.
          renews: state.renews && sync.enabled && state.lastSyncOk === true,
        }
        : null,
      invalid: !!state.license && !installed,
      invalidReason,
      settingsDamaged: bwl1CutoffSettingDamaged(),
      users: {
        total: counts.total,
        active7d: counts.active7d,
        seats: license?.seats ?? null,
        over: license ? usersOverSeats(license, counts.total) : 0,
      },
      sync: {
        enabled: sync.enabled,
        source: sync.source,
        setting: state.sync,
        lastSyncAt: state.lastSyncAt,
        lastSyncOk: state.lastSyncOk,
        lastSyncError: state.lastSyncError,
        nextScheduledAt: state.nextScheduledAt,
      },
      notices: license ? state.notices : [],
      serverUrl: licenseServerUrl(),
      reportPreview,
    };
    return json(status);
  } catch (err) {
    logger.error('license GET error', { error: err instanceof Error ? err.message : 'unknown' });
    const unavailable = storedDataUnavailableResponse(err);
    if (unavailable) return unavailable;
    return jsonError('Internal server error', 500);
  }
}

/**
 * POST /api/admin/license
 *   install  : { action, license: string }   an uploaded licence file
 *   activate : { action, code: string }      the code from the shop
 *              Both take `via` ('link' or 'mail': where it came from) and
 *              `confirm` (a licence id), and may answer with a LicenseQuestion
 *              instead of installing. After the yes, `activate` also takes
 *              `shown`: the customer and hosts the admin saw.
 *   remove   : { action }
 *   set-sync : { action, enabled: boolean }  the daily sync
 *   sync-now : { action }
 *   support  : { action, subject, message, replyTo, includeDiagnostics }
 */
export async function POST(request: NextRequest) {
  try {
    const auth = await requireAdminAuth(request);
    if ('error' in auth) return auth.error;
    const ip = getClientIP(request);

    const body = (await readJsonBody(request)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || typeof body.action !== 'string') {
      return jsonError('action required', 400);
    }

    if (body.action === 'install') {
      if (typeof body.license !== 'string' || !body.license.trim()) return jsonError('A licence is required.', 400);
      if (body.license.length > MAX_LICENSE_TEXT_LENGTH) return jsonError('This file is too large to be a Bulwark licence.', 400);
      const verified = await verifyLicense(body.license);
      const question = verified.ok ? await licenseQuestion(verified.license, body, request) : null;
      if (question) return json({ ok: true, confirm: question });
      const result = await installLicense(body.license);
      if (!result.ok) {
        await auditLog('license.install', { ok: false, reason: result.reason ?? null }, ip);
        return jsonError(result.error, 400);
      }
      const synced = await syncAfterInstall();
      await auditLog('license.install', { ...who(result.license), testKey: result.testKey, synced }, ip);
      return json({ ok: true, synced });
    }

    if (body.action === 'activate') {
      const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
      if (!ACTIVATION_CODE.test(code)) return jsonError('This does not look like an activation code.', 400);
      const sync = await effectiveSync();
      if (!sync.enabled && sync.source !== 'file') {
        return jsonError(`${NO_SERVER_CONTACT} Upload the licence file instead.`, 409);
      }
      let question: LicenseQuestion | null = null;
      const result = await activateWithCode(code, async (license) => {
        question = await licenseQuestion(license, body, request);
        return !question;
      }, shownLicense(body));
      // A used-up code leaves the licence text with the page, which installs it on the admin's yes.
      if (result.ok === 'ask') return json({ ok: true, confirm: question, ...(result.text ? { license: result.text } : {}) });
      if (!result.ok) {
        // Whatever the licence server answered, the code stays out of the log.
        const error = result.error.split(code).join('[code]');
        await auditLog('license.activate', { ok: false, error, status: result.status ?? null }, ip);
        // A licence that doesn't verify is a 400 like an uploaded one; anything else came from the licence server.
        return jsonError(error, result.reason ? 400 : 502);
      }
      const synced = await syncAfterInstall();
      await auditLog('license.activate', { ...who(result.license), testKey: result.testKey, synced }, ip);
      return json({ ok: true, synced });
    }

    if (body.action === 'remove') {
      const before = await installedLicense(await loadState());
      await removeLicense();
      await auditLog('license.remove', who(before?.license), ip);
      return json({ ok: true });
    }

    if (body.action === 'set-sync') {
      if (typeof body.enabled !== 'boolean') return jsonError('enabled must be true or false', 400);
      const sync = await effectiveSync();
      if (sync.source !== 'file') return jsonError(SYNC_LOCKED[sync.source], 409);
      const setting = body.enabled ? 'on' : 'off';
      let before: string | undefined;
      const state = await updateState((current) => {
        before = current.sync;
        current.sync = setting;
      });
      await auditLog('license.set-sync', { ...who((await installedLicense(state))?.license), from: before, to: setting }, ip);
      return json({ ok: true });
    }

    if (body.action === 'sync-now') {
      const result = await syncOnce({ reason: 'admin-manual' });
      const installed = await installedLicense(await loadState());
      await auditLog(
        'license.sync-now',
        { ...who(installed?.license), ok: result.ok, renewed: result.renewed ?? false, error: result.error ?? null },
        ip,
      );
      if (result.ok) return json({ ok: true, renewed: result.renewed ?? false });
      if (result.error === NO_LICENSE_ERROR) return jsonError('No licence is installed.', 400);
      if (result.error === SYNC_OFF_ERROR) return jsonError('The daily sync is switched off.', 409);
      if (!installed) return jsonError('The installed licence does not verify. Upload the licence file again.', 400);
      return jsonError(result.error ?? 'The licence server could not be reached.', 502);
    }

    if (body.action === 'support') {
      const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      const replyTo = typeof body.replyTo === 'string' ? body.replyTo.trim() : '';
      if (!subject || subject.length > MAX_SUBJECT || /[\r\n]/.test(subject)) {
        return jsonError(`The subject must be one line of 1 to ${MAX_SUBJECT} characters.`, 400);
      }
      if (!message || message.length > MAX_MESSAGE) {
        return jsonError(`The message must have 1 to ${MAX_MESSAGE} characters.`, 400);
      }
      if (!isValidEmail(replyTo)) return jsonError('The reply address is not an email address.', 400);
      if (body.includeDiagnostics !== undefined && typeof body.includeDiagnostics !== 'boolean') {
        return jsonError('includeDiagnostics must be true or false', 400);
      }
      const includeDiagnostics = body.includeDiagnostics === true;

      const state = await loadState();
      const installed = await installedLicense(state);
      if (!installed) return jsonError('No licence is installed.', 400);
      if (!hasEntitlement(installed.license, 'support')) return jsonError('This licence does not include support.', 403);
      const sync = await effectiveSync(state);
      if (!sync.enabled && sync.source !== 'file') {
        return jsonError(`${NO_SERVER_CONTACT} Write to the support address from your contract instead.`, 409);
      }

      const result = await sendSupportRequest({ subject, message, replyTo, includeDiagnostics });
      // Who asked and whether it went out. What they wrote stays between them and support.
      await auditLog(
        'license.support',
        {
          ...who(installed.license),
          ok: result.ok,
          reference: result.ok ? result.reference : null,
          includeDiagnostics,
          ...(result.ok ? {} : { status: result.status ?? null }),
        },
        ip,
      );
      if (!result.ok) return jsonError(result.error, 502);
      return json({ ok: true, reference: result.reference });
    }

    return jsonError('unknown action', 400);
  } catch (err) {
    logger.error('license POST error', { error: err instanceof Error ? err.message : 'unknown' });
    const unavailable = storedDataUnavailableResponse(err);
    if (unavailable) return unavailable;
    return jsonError('Internal server error', 500);
  }
}
