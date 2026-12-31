// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseNoThirdPartyEnv } from '@/lib/third-party-mode';
import { parseBool } from '../../scripts/lite/lib.mjs';

describe('on/off settings from the environment', () => {
  let warnings: string[];
  let envFlag: typeof import('@/lib/env-flag').envFlag;
  let reportEnvSwitches: typeof import('@/lib/env-flag').reportEnvSwitches;

  beforeEach(async () => {
    vi.resetModules();
    warnings = [];
    const { logger } = await import('@/lib/logger');
    vi.spyOn(logger, 'warn').mockImplementation((message: string) => { warnings.push(message); });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    ({ envFlag, reportEnvSwitches } = await import('@/lib/env-flag'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each(['"true"', "'true'", 'true # audit', ' "on" # x', 'YES', '1'])('reads %j as on', (value) => {
    expect(envFlag('A', value)).toBe(true);
  });

  it.each(['"false"', 'off # later', "'0'", 'No'])('reads %j as off', (value) => {
    expect(envFlag('A', value)).toBe(false);
  });

  it('keeps cookies usable over http unless COOKIE_SECURE is true', async () => {
    const { secureCookieFlag } = await import('@/lib/oauth/cookie-config').then((m) => ({ secureCookieFlag: () => m.getCookieOptions().secure }));
    vi.stubEnv('COOKIE_SECURE', 'disabled');
    expect(secureCookieFlag()).toBe(false);
    vi.stubEnv('COOKIE_SECURE', 'true');
    expect(secureCookieFlag()).toBe(true);
    expect(warnings).toEqual([expect.stringMatching(/^COOKIE_SECURE="disabled".*counts as off.*Use true, or false, 0/)]);
  });

  it.each([['COOKIE_SECURE', 'true', '"true"'], ['COOKIE_SECURE', 'true', 'yes'], ['SHARED_STORE_EXPORT', '1', 'true']])('switches %s on with %s only, not with %s', (name, word, other) => {
    expect(envFlag(name, word)).toBe(true);
    expect(envFlag(name, other)).toBe(false);
    reportEnvSwitches([], { [name]: other });
    expect(warnings).toEqual([expect.stringContaining(`counts as off. To switch it on, write ${name}=${word} without quotes`)]);
  });

  it.each([['disabled', false], ['"true"', true]])('reads OAUTH_ONLY=%s as %s', async (value, on) => {
    vi.stubEnv('OAUTH_ONLY', value);
    const { configManager } = await import('@/lib/admin/config-manager');
    expect(configManager.get('oauthOnly', false)).toBe(on);
  });

  it.each([['writable', false], ['"true"', true]])('reads ADMIN_CONFIG_READONLY=%s as %s', async (value, on) => {
    vi.stubEnv('ADMIN_CONFIG_READONLY', value);
    const { isConfigReadOnly } = await import('@/lib/admin/paths');
    expect(isConfigReadOnly()).toBe(on);
  });

  it.each([
    ['NO_THIRD_PARTY_TRAFFIC', true],
    ['OTEL_SDK_DISABLED', true],
    ['BULWARK_TELEMETRY_DISABLED', true],
    ['SUB_ADDRESSING_ENABLED', true],
    ['BULWARK_UPDATE_CHECK', false],
    ['BULWARK_LICENSE_SYNC', false],
    ['BULWARK_TELEMETRY', false],
    ['BULWARK_TELEMETRY_ERRORS', false],
    ['COOKIE_SECURE', false],
    ['OAUTH_ONLY', false],
    ['ADMIN_CONFIG_READONLY', false],
    ['OAUTH_END_SESSION', false],
    ['OAUTH_REVOKE_ON_SIGN_OUT', false],
    ['BIMI_REQUIRE_CERTIFICATE', false],
    ['ADMIN_PASSWORD_LOGIN', false],
    ['DEMO_MODE', false],
  ])('counts a word it does not know for %s as on: %s', (name, on) => {
    expect(envFlag(name, 'enabled')).toBe(on);
    expect(warnings).toEqual([expect.stringContaining(`${name}="enabled"`)]);
  });

  it('keeps the no third party switches on for what it cannot read', () => {
    expect(parseNoThirdPartyEnv('enabled')).toBe(true);
    expect(parseBool('enabled', false, { unknown: true })).toBe(true);
    expect(parseBool(' ', true)).toBe(false);
  });

  it('writes one line at start about each switch that is not plainly written', () => {
    const env = {
      OAUTH_ONLY: '"true"', DEMO_MODE: '1', SHARED_STORE_EXPORT: 'true', SUB_ADDRESSING_ENABLED: '0', COOKIE_SECURE: 'auto',
      STALWART_FREE_BUSY_SHARING: '"true"',
      STALWART_FEATURES: 'true', BULWARK_TELEMETRY: 'off', BULWARK_UPDATE_CHECK: 'false', BULWARK_TELEMETRY_ERRORS: 'daily', SETTINGS_SYNC_ENABLED: '',
    };
    reportEnvSwitches(['OAUTH_ONLY', 'DEMO_MODE', 'STALWART_FEATURES', 'SETTINGS_SYNC_ENABLED'], env);
    expect(warnings.map((line) => line.split(/[ =]/)[0]).sort()).toEqual(['COOKIE_SECURE', 'DEMO_MODE', 'OAUTH_ONLY', 'SHARED_STORE_EXPORT', 'STALWART_FREE_BUSY_SHARING', 'SUB_ADDRESSING_ENABLED']);
  });
});
