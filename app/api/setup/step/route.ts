import { NextRequest, NextResponse } from 'next/server';
import { configWriteErrorResponse } from '@/lib/admin/config-read-only-response';
import { configManager } from '@/lib/admin/config-manager';
import { CONFIG_ENV_MAP } from '@/lib/admin/types';
import { parseJmapServers } from '@/lib/admin/jmap-servers';
import { mailProxyUrl } from '@/lib/mail-proxy/client';
import { withoutTrailingSlashes } from '@/lib/http-url';
import { effectiveConsent, updateState, reschedule } from '@/lib/telemetry';
import { logger } from '@/lib/logger';
import { setupWizardRefusal } from '@/lib/api/setup-wizard-gate';
import { readJsonBody } from '@/lib/api/json-body';

export const dynamic = 'force-dynamic';

const MIN_SESSION_SECRET_LENGTH = 32;

/**
 * Mapping of wizard-friendly step keys to the config keys they update. Each
 * step's PATCH validates against this allowlist so a compromised wizard
 * client can't slip in arbitrary config keys.
 */
const STEP_KEYS: Record<string, string[]> = {
  server: [
    'appName',
    'jmapServerUrl',
    'stalwartFeaturesEnabled',
    'jmapServers',
    'jmapServerAutoPickByDomain',
  ],
  auth: [
    'oauthEnabled',
    'oauthOnly',
    'oauthClientId',
    'oauthClientSecret',
    'oauthIssuerUrl',
  ],
  security: ['sessionSecret', 'settingsSyncEnabled'],
  logging: ['logFormat', 'logLevel'],
  branding: [
    'faviconUrl',
    'appLogoLightUrl',
    'appLogoDarkUrl',
    'loginLogoLightUrl',
    'loginLogoDarkUrl',
    'loginCompanyName',
    'loginImprintUrl',
    'loginPrivacyPolicyUrl',
    'loginWebsiteUrl',
  ],
};

/**
 * POST /api/setup/step
 * Body: { step: 'server' | 'auth' | ..., values: Record<string, unknown> }
 *
 * Persists partial config under the admin override (config.json). Each
 * step's allowed keys are restricted by STEP_KEYS so the client can only
 * touch what the corresponding screen owns.
 */
export async function POST(request: NextRequest) {
  const wizardRefused = await setupWizardRefusal();
  if (wizardRefused) return wizardRefused;

  const body: { step?: unknown; values?: unknown } = await readJsonBody(request);
  if (body === undefined) return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });

  const step = typeof body?.step === 'string' ? body.step : '';
  const values = body?.values;
  const allowedKeys = STEP_KEYS[step];
  if (!allowedKeys) {
    return NextResponse.json({ error: `Unknown step: ${step}` }, { status: 400 });
  }
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    return NextResponse.json({ error: 'values must be an object' }, { status: 400 });
  }

  const valuesObj = { ...(values as Record<string, unknown>) };

  // Telemetry consent lives in the telemetry state file, not admin config, so
  // it has no CONFIG_ENV_MAP entry. Pull it out of the security step and
  // persist it directly, mirroring POST /api/admin/telemetry (set-consent).
  if (step === 'security' && 'telemetryConsent' in valuesObj) {
    const consent = valuesObj.telemetryConsent;
    delete valuesObj.telemetryConsent;
    if (consent !== 'on' && consent !== 'off') {
      return NextResponse.json({ error: 'telemetryConsent must be "on" or "off"' }, { status: 400 });
    }
    // A BULWARK_TELEMETRY env var hard-locks the choice; don't fight it.
    const { source } = await effectiveConsent();
    if (source !== 'env') {
      const now = new Date().toISOString();
      // Against the stored state, so a schedule written meanwhile stays.
      await updateState((tstate) => {
        tstate.consent = consent;
        if (consent === 'on' && !tstate.consentedAt) tstate.consentedAt = now;
      });
      await reschedule();
    }
  }

  const updates: Record<string, unknown> = {};
  // Branding fields left or made empty: stored as '' they would hide the bundled default.
  const emptied: string[] = [];
  for (const [key, value] of Object.entries(valuesObj)) {
    if (!allowedKeys.includes(key)) {
      return NextResponse.json({ error: `Key not allowed in step ${step}: ${key}` }, { status: 400 });
    }
    if (!(key in CONFIG_ENV_MAP)) {
      return NextResponse.json({ error: `Unknown config key: ${key}` }, { status: 400 });
    }
    // Admin sign-in and remember me refuse a shorter key (lib/admin/session.ts,
    // lib/auth/crypto.ts), so saving one would break them right after setup.
    if (key === 'sessionSecret' && (typeof value !== 'string' || value.length < MIN_SESSION_SECRET_LENGTH)) {
      return NextResponse.json(
        { error: `sessionSecret must be at least ${MIN_SESSION_SECRET_LENGTH} characters` },
        { status: 400 },
      );
    }
    if (key === 'jmapServers') {
      // Sanitize: drop entries with bad ids, dup ids, or non-HTTP URLs
      // before they're persisted. Mirrors the admin config PATCH route.
      if (value != null && !Array.isArray(value)) {
        return NextResponse.json({ error: 'jmapServers must be an array' }, { status: 400 });
      }
      const sanitized = parseJmapServers(value);
      const incomingCount = Array.isArray(value) ? value.length : 0;
      if (sanitized.length !== incomingCount) {
        return NextResponse.json(
          { error: `One or more jmapServers entries were invalid (kept ${sanitized.length}/${incomingCount})` },
          { status: 400 },
        );
      }
      updates[key] = sanitized;
      continue;
    }
    if (step === 'branding' && value === '') {
      emptied.push(key);
      continue;
    }
    updates[key] = value;
  }

  try {
    await configManager.ensureLoaded();
    // A JMAP server chosen after the mail proxy (PUT /api/setup/mail-proxy, or
    // JMAP_INTERNAL_SERVER_URL in its Compose file): Bulwark's own requests
    // must not keep going to the proxy.
    if ('jmapServerUrl' in updates) {
      const internal = (configManager.get<string>('jmapInternalServerUrl', '') || '').trim();
      if (internal && withoutTrailingSlashes(internal) === mailProxyUrl()) updates.jmapInternalServerUrl = '';
    }
    await configManager.setAdminConfig(updates);
    if (emptied.length > 0) {
      const sources = configManager.getAllWithSources();
      for (const key of emptied) {
        if (sources[key]?.source === 'admin') await configManager.removeAdminOverride(key);
      }
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    const refused = configWriteErrorResponse(error);
    if (refused) return refused;
    logger.error('Wizard step save failed', {
      step,
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return NextResponse.json({ error: 'Failed to save step' }, { status: 500 });
  }
}
