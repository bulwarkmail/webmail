import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAuth, getClientIP } from '@/lib/admin/session';
import { auditLog } from '@/lib/admin/audit';
import { isConfigReadOnly, ConfigReadOnlyError } from '@/lib/admin/paths';
import { logger } from '@/lib/logger';
import { readJsonBody } from '@/lib/api/json-body';
import { storedDataUnavailableResponse } from '@/lib/stored-data-errors';
import { errorMessage } from '@/lib/error-message';
import { readOverview, readStatus, isAgentPresent, UpdaterSeqError, writeRequest, writeSettings } from '@/lib/updater/files';
import { isUpdaterAction, validateSettingsInput } from '@/lib/updater/validate';

const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * GET /api/admin/updater
 * Whether the host's update agent is there, and what it reports: status,
 * the last runs, and whether the settings can be changed here.
 */
export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdminAuth(request);
    if ('error' in auth) return auth.error;
    return NextResponse.json(await readOverview(), { headers: NO_STORE });
  } catch (err) {
    logger.error('updater admin GET error', { error: errorMessage(err) });
    const unavailable = storedDataUnavailableResponse(err, NO_STORE);
    if (unavailable) return unavailable;
    return NextResponse.json({ error: 'failed' }, { status: 500, headers: NO_STORE });
  }
}

/**
 * POST /api/admin/updater
 *   { action: 'check' | 'update' | 'rollback' | 'restart' | 'reboot' }
 *   { settings: { channel, window, timezone, securityImmediately, osUpdates, osReboot } }
 * Writes the request or the settings for the agent and answers the seq the
 * agent reports in status.json once it took them. Settings are refused
 * while the admin config is read-only; actions are not, they change no config.
 */
export async function POST(request: NextRequest) {
  try {
    const auth = await requireAdminAuth(request);
    if ('error' in auth) return auth.error;
    const ip = getClientIP(request);

    const body = (await readJsonBody(request)) as Record<string, unknown> | null | undefined;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'action or settings required' }, { status: 400 });
    }
    const keys = Object.keys(body);
    if (keys.length !== 1 || (keys[0] !== 'action' && keys[0] !== 'settings')) {
      return NextResponse.json({ error: 'send exactly one of action or settings' }, { status: 400 });
    }

    if (keys[0] === 'settings') {
      if (isConfigReadOnly()) {
        return NextResponse.json({ error: new ConfigReadOnlyError('change the update settings').message }, { status: 409 });
      }
      const checked = validateSettingsInput(body.settings);
      if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: 400 });
      const status = await agentStatus();
      if (!status) return noAgent();
      const seq = await writeSettings(checked.settings, status);
      await auditLog('updater.settings', { from: status.settings, to: checked.settings, seq }, ip);
      return NextResponse.json({ ok: true, seq }, { headers: NO_STORE });
    }

    if (!isUpdaterAction(body.action)) {
      return NextResponse.json({ error: 'unknown action' }, { status: 400 });
    }
    const status = await agentStatus();
    if (!status) return noAgent();
    const seq = await writeRequest(body.action, status);
    await auditLog(`updater.${body.action}`, { version: status.current.version, available: status.available?.version ?? null, seq }, ip);
    return NextResponse.json({ ok: true, seq }, { headers: NO_STORE });
  } catch (err) {
    if (err instanceof UpdaterSeqError) {
      return NextResponse.json({ error: err.message }, { status: 409, headers: NO_STORE });
    }
    logger.error('updater admin POST error', { error: errorMessage(err) });
    const unavailable = storedDataUnavailableResponse(err, NO_STORE);
    if (unavailable) return unavailable;
    return NextResponse.json(
      { error: 'The webmail could not write to the updater directory. Run bulwark status on the host.' },
      { status: 500, headers: NO_STORE },
    );
  }
}

/** The agent's status, only while its heartbeat is fresh: the seq to write comes from it. */
async function agentStatus() {
  if (!(await isAgentPresent())) return null;
  return readStatus();
}

function noAgent() {
  return NextResponse.json(
    { error: 'The updater on the host is not running or has not written its status yet. Run bulwark status on the host.' },
    { status: 409, headers: NO_STORE },
  );
}
