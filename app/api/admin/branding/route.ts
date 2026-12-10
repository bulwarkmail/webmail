import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAuth, getClientIP } from '@/lib/admin/session';
import { auditLog } from '@/lib/admin/audit';
import { configManager } from '@/lib/admin/config-manager';
import { assertWritable } from '@/lib/admin/paths';
import {
  normalizeHost,
  parseDomainBranding,
  type DomainBrandingEntry,
  type BrandingOverrideKey,
} from '@/lib/admin/domain-branding';
import { logger } from '@/lib/logger';
import { configReadOnlyResponse } from '@/lib/admin/config-read-only-response';
import {
  MAX_BRANDING_FILE_SIZE,
  brandingExtension,
  brandingFileName,
  brandingFileRefusal,
  deleteBrandingAssets,
  isSlotAsset,
  storeBrandingAsset,
} from '@/lib/admin/branding-upload';
import { announceChange } from '@/lib/shared-store/changes';

// The login background is a photo more often than not.
const MAX_BACKGROUND_SIZE = 5 * 1024 * 1024; // 5 MB
const BACKGROUND_SLOTS = new Set<string>(['loginBackgroundLightUrl', 'loginBackgroundDarkUrl']);

type UploadSlot = BrandingOverrideKey;

/** Slots that correspond to branding config keys */
const VALID_SLOTS = new Set<UploadSlot>([
  'faviconUrl',
  'pwaIconUrl',
  'notificationBadgeUrl',
  'appLogoLightUrl',
  'appLogoDarkUrl',
  'loginLogoLightUrl',
  'loginLogoDarkUrl',
  'loginBackgroundLightUrl',
  'loginBackgroundDarkUrl',
  'pwaScreenshotMobileUrl',
  'pwaScreenshotDesktopUrl',
]);

// Exact hostnames only (no wildcards): wildcards can't be uploaded against
// because we'd need a real subdomain to serve the file from.
const EXACT_HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;

/** Filename used to store a per-host uploaded asset. */
function domainAssetName(host: string, slot: BrandingOverrideKey, ext: string): string {
  return brandingFileName(`domain__${host}__${slot}${ext}`);
}

/** True if the file belongs to the given host+slot (any extension). */
function isDomainAssetFor(filename: string, host: string, slot: BrandingOverrideKey): boolean {
  const prefix = brandingFileName(`domain__${host}__${slot}.`);
  return filename.startsWith(prefix);
}

/** Merge a per-host update into the existing domainBranding array. */
function mergeDomainEntry(
  current: DomainBrandingEntry[],
  host: string,
  patch: Partial<DomainBrandingEntry>,
): DomainBrandingEntry[] {
  const next = current.slice();
  const idx = next.findIndex(e => e.host === host);
  if (idx === -1) {
    next.push({ host, ...patch });
  } else {
    next[idx] = { ...next[idx], ...patch };
  }
  return next;
}

/** Remove keys from a host's entry. If the entry has nothing left besides
 *  `host`, drop it entirely. */
function clearDomainKeys(
  current: DomainBrandingEntry[],
  host: string,
  keys: BrandingOverrideKey[],
): DomainBrandingEntry[] {
  const idx = current.findIndex(e => e.host === host);
  if (idx === -1) return current;
  const entry = { ...current[idx] };
  for (const key of keys) delete (entry as Record<string, unknown>)[key];
  const next = current.slice();
  if (Object.keys(entry).filter(k => k !== 'host').length === 0) {
    next.splice(idx, 1);
  } else {
    next[idx] = entry;
  }
  return next;
}

/** Whether `file` is the asset of `slot`: for `host` when given, else the global one. */
function isAssetOf(file: string, slot: BrandingOverrideKey, host: string): boolean {
  return host ? isDomainAssetFor(file, host, slot) : isSlotAsset(file, slot);
}

/**
 * POST /api/admin/branding - Upload a branding image file
 *
 * Expects multipart/form-data with:
 *   - file: the image file
 *   - slot: which branding field this is for (e.g. "faviconUrl")
 *   - host (optional): when set, the upload is stored against the
 *     per-domain entry for that hostname instead of the global default.
 */
export async function POST(request: NextRequest) {
  try {
    const result = await requireAdminAuth(request);
    if ('error' in result) return result.error;
    // Refuse before touching the branding dir: the config write that
    // follows would fail only after the files had already changed.
    assertWritable('change branding');

    const ip = getClientIP(request);
    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    const slot = formData.get('slot') as string | null;
    const rawHost = (formData.get('host') as string | null) ?? '';

    if (!file || !slot) {
      return NextResponse.json({ error: 'Missing file or slot' }, { status: 400 });
    }

    if (!VALID_SLOTS.has(slot as UploadSlot)) {
      return NextResponse.json({ error: `Invalid slot: ${slot}` }, { status: 400 });
    }

    const host = rawHost ? normalizeHost(rawHost) : '';
    if (host && !EXACT_HOST_RE.test(host)) {
      return NextResponse.json(
        { error: `Invalid host: ${rawHost} (wildcards must be configured by URL, not upload)` },
        { status: 400 },
      );
    }

    const refused = brandingFileRefusal(file, BACKGROUND_SLOTS.has(slot) ? MAX_BACKGROUND_SIZE : MAX_BRANDING_FILE_SIZE);
    if (refused) return refused;

    const ext = brandingExtension(file.type);
    const safeName = host
      ? domainAssetName(host, slot as BrandingOverrideKey, ext)
      : brandingFileName(`${slot}${ext}`);
    const servedUrl = await storeBrandingAsset(safeName, file, (f) => isAssetOf(f, slot as BrandingOverrideKey, host));
    await configManager.ensureLoaded();

    if (host) {
      // Built on the stored list, so a save of another domain at the same
      // time (here or on another instance) stays.
      await configManager.updateAdminConfig<unknown>('domainBranding', (current) =>
        mergeDomainEntry(parseDomainBranding(current), host, { [slot]: servedUrl }), []);
    } else {
      await configManager.setAdminConfig({ [slot]: servedUrl });
    }

    await announceChange('branding');
    await auditLog('branding_upload', {
      slot,
      host: host || undefined,
      filename: safeName,
      size: file.size,
      mimeType: file.type,
    }, ip);

    return NextResponse.json({ url: servedUrl, filename: safeName });
  } catch (error) {
    const readOnly = configReadOnlyResponse(error);
    if (readOnly) return readOnly;
    logger.error('Branding upload error', { error: error instanceof Error ? error.message : 'Unknown error' });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

/**
 * DELETE /api/admin/branding - Remove an uploaded branding file
 *
 * Expects JSON body: { slot: string, host?: string }
 *
 * When `host` is provided, only the per-domain asset for that host+slot is
 * removed (and the override in `domainBranding[host][slot]` is cleared).
 * Otherwise the global asset and config override are removed.
 */
export async function DELETE(request: NextRequest) {
  try {
    const result = await requireAdminAuth(request);
    if ('error' in result) return result.error;
    // Refuse before touching the branding dir: the config write that
    // follows would fail only after the files had already changed.
    assertWritable('change branding');

    const ip = getClientIP(request);
    const body = await request.json().catch(() => ({})) as { slot?: string; host?: string };
    const slot = body.slot;
    const rawHost = body.host ?? '';

    if (!slot || !VALID_SLOTS.has(slot as UploadSlot)) {
      return NextResponse.json({ error: 'Invalid or missing slot' }, { status: 400 });
    }

    const host = rawHost ? normalizeHost(rawHost) : '';
    if (host && !EXACT_HOST_RE.test(host)) {
      return NextResponse.json({ error: `Invalid host: ${rawHost}` }, { status: 400 });
    }

    const removed = await deleteBrandingAssets((f) => isAssetOf(f, slot as BrandingOverrideKey, host));

    await configManager.ensureLoaded();
    if (host) {
      await configManager.updateAdminConfig<unknown>('domainBranding', (current) =>
        clearDomainKeys(parseDomainBranding(current), host, [slot as BrandingOverrideKey]), []);
    } else {
      await configManager.removeAdminOverride(slot);
    }

    await announceChange('branding');
    await auditLog('branding_delete', { slot, host: host || undefined, fileRemoved: removed }, ip);

    return NextResponse.json({ success: true });
  } catch (error) {
    const readOnly = configReadOnlyResponse(error);
    if (readOnly) return readOnly;
    logger.error('Branding delete error', { error: error instanceof Error ? error.message : 'Unknown error' });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
