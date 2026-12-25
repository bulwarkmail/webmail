import { configManager } from '@/lib/admin/config-manager';
import {
  matchDomainBranding,
  parseDomainBranding,
  pickRequestHost,
  type BrandingOverrideKey,
  type DomainBrandingEntry,
} from '@/lib/admin/domain-branding';

/**
 * The DOMAIN_BRANDING entry of the requesting host, empty for a host without
 * one. Callers await configManager.ensureLoaded() first.
 */
export function hostBranding(request: Parameters<typeof pickRequestHost>[0]): Partial<DomainBrandingEntry> {
  return matchDomainBranding(
    pickRequestHost(request),
    parseDomainBranding(configManager.get<unknown>('domainBranding', [])),
  );
}

/** A branding setting for a host: its entry's own value when that sets one, else the global admin/env/default value. */
export function brandedSetting<T>(entry: Partial<DomainBrandingEntry>, key: BrandingOverrideKey, fallback: T): T {
  const override = entry[key];
  if (typeof override === 'string' && override.length > 0) return override as T;
  return configManager.get<T>(key, fallback);
}
