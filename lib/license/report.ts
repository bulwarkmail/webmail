import { instanceFacts } from '@/lib/telemetry/payload';
import { getLoginCounts } from '@/lib/telemetry/login-tracker';
import type { LicenseReport } from './types';

/**
 * What a licensed instance sends with its daily sync: what it runs and how
 * many accounts signed in. Exact numbers, where the anonymous heartbeat
 * sends ranges, and under the licence instead of anonymously. No user names,
 * addresses or host names; the licence server already knows the customer.
 */
export async function buildReport(): Promise<LicenseReport> {
  const facts = await instanceFacts();
  const users = await getLoginCounts();
  return {
    schema: 1,
    ts: new Date().toISOString(),
    version: facts.version,
    build: facts.build,
    platform: facts.platform,
    node_version: facts.node_version,
    os_family: facts.os_family,
    stalwart_version: facts.stalwart_version,
    features: { ...facts.features },
    users: { total_90d: users.total, active_7d: users.active7d },
    extensions_installed: facts.extensions_installed,
    themes_installed: facts.themes_installed,
  };
}
