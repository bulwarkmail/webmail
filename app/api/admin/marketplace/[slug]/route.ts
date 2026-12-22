import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAuth } from '@/lib/admin/session';
import { logger } from '@/lib/logger';
import { openPackage, readManifest, readText } from '@/lib/extension-package';
import { configManager } from '@/lib/admin/config-manager';
import { checkBundleSignature, requirePostQuantumFromConfig, type SignatureCheck } from '@/lib/admin/directory-keys';
import { RELEASE_VERSION } from '@/lib/release-version';
import {
  APP_VERSION,
  DirectoryError,
  compatQuery,
  directoryJson,
  getDirectoryChannel,
  getDirectoryUrl,
  directoryOff,
  DIRECTORY_OFF_MESSAGE,
  historyFor,
  installedExtensions,
  installedStateOf,
  readBundleBytes,
  toListing,
  v2Url,
  type DirectoryDetail,
  type DirectoryVersion,
} from '@/lib/admin/marketplace-directory';
import { IMPLICIT_PERMISSIONS, MAX_PLUGIN_SIZE, MAX_THEME_SIZE } from '@/lib/plugin-types';
import { declaredPermissions, HIGH_RISK_PERMISSIONS } from '@/lib/plugin-sandbox/permission-text';
import { getPluginRegistry } from '@/lib/admin/plugin-registry';
import { productName } from '@/lib/product-name';
import { withAppName } from '@/lib/settings-search';

const MAX_PREVIEW_SOURCE_LEN = 100_000;

/** For a directory that predates it. It only lists what it knows about, and admin pages are in English. */
const LOCAL_PERMISSION_TEXT: Record<string, { title: string; body: string }> = {
  keystore: {
    title: 'Use certificates on this computer',
    body: 'Ask to sign and decrypt messages with certificates on this computer or a smart card. The app asks each user first. The plugin never gets the private key, but while they allow it, it can sign in their name and read what it decrypts.',
  },
  'media:microphone': {
    title: 'Use the microphone',
    body: 'Listen and record through the microphone in its own panels. The app asks each user first, and the browser asks as well.',
  },
  'media:camera': {
    title: 'Use the camera',
    body: 'See and record through the camera in its own panels. The app asks each user first, and the browser asks as well.',
  },
  'media:screen': {
    title: 'Share the screen',
    body: 'See and record a screen, a window or a tab. The app asks each user first, and they pick in the browser what to share each time.',
  },
  'ui:fullscreen': {
    title: 'Fill the screen',
    body: 'Show its own panels full screen, for example a video. Escape goes back.',
  },
};

/** A version row as the detail page renders it. */
function versionRow(v: DirectoryVersion) {
  return {
    version: v.version,
    channel: v.channel,
    publishedAt: v.publishedAt,
    minAppVersion: v.minAppVersion,
    maxAppVersion: v.maxAppVersion,
    permissions: v.permissions ?? [],
    size: v.size,
    sha256: v.sha256,
    yanked: v.yanked,
    changelog: v.changelog ?? null,
    notes: v.notes ?? null,
    downloads: v.downloads ?? 0,
    signed: !!v.signature,
    commit: v.provenance?.source?.commit ?? null,
  };
}

/**
 * GET /api/admin/marketplace/[slug]?version=
 *
 * Everything the preview page shows for one extension: the directory's
 * listing, every version it has (withdrawn ones included, so an installed
 * version that was withdrawn is shown as such), the bundle of the version
 * being previewed (its manifest and a capped source listing, after the
 * signature check), what is installed here, and the versions this server
 * still keeps for a rollback.
 *
 * `version` picks the version to preview - an install link from the
 * directory names one. Without it, or when the directory no longer has it,
 * the newest version this Bulwark can run is previewed.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  try {
    const result = await requireAdminAuth(request);
    if ('error' in result) return result.error;
    if (await directoryOff()) {
      return NextResponse.json({ error: DIRECTORY_OFF_MESSAGE, code: 'no-third-party-traffic' }, { status: 403 });
    }

    const { slug } = await params;
    const requested = request.nextUrl.searchParams.get('version');
    if (requested && !RELEASE_VERSION.test(requested)) {
      return NextResponse.json({ error: 'Invalid version' }, { status: 400 });
    }

    const directoryUrl = await getDirectoryUrl();
    const channel = getDirectoryChannel();

    // 1. Listing and every version, from the directory.
    let detail: DirectoryDetail;
    let versions: DirectoryVersion[];
    try {
      const base = `/extensions/${encodeURIComponent(slug)}`;
      [detail, versions] = await Promise.all([
        directoryJson<{ data: DirectoryDetail }>(v2Url(directoryUrl, base, compatQuery())).then((r) => r.data),
        directoryJson<{ data: DirectoryVersion[] }>(
          v2Url(directoryUrl, `${base}/versions`, { include: channel === 'beta' ? 'yanked,beta' : 'yanked' }),
        ).then((r) => r.data ?? []),
      ]);
    } catch (err) {
      if (err instanceof DirectoryError) {
        return NextResponse.json(
          { error: err.status === 404 ? 'Extension not found' : err.message },
          { status: err.status === 404 ? 404 : 502 },
        );
      }
      throw err;
    }

    const type: 'plugin' | 'theme' = detail.type === 'theme' ? 'theme' : 'plugin';

    // 2. Which version to preview.
    const requestedRow = requested ? versions.find((v) => v.version === requested) ?? null : null;
    const preview = requestedRow ?? detail.latest ?? detail.newest ?? versions[0] ?? null;

    // 3. Pull that bundle so the admin sees what is actually inside.
    let manifest: Record<string, unknown> | null = null;
    let sourcePreview: { name: string; content: string; truncated: boolean } | null = null;
    let bundleError: string | null = null;
    let bundleSize = 0;
    let signature: SignatureCheck | null = null;

    if (preview) {
      try {
        const bundleUrl = v2Url(
          directoryUrl,
          `/extensions/${encodeURIComponent(slug)}/versions/${encodeURIComponent(preview.version)}/bundle`,
        );
        const bundleRes = await fetch(bundleUrl.toString(), { signal: AbortSignal.timeout(30000) });

        if (!bundleRes.ok) {
          bundleError = `Bundle download failed (${bundleRes.status})`;
        } else {
          const buffer = await readBundleBytes(bundleRes, type === 'theme' ? MAX_THEME_SIZE : MAX_PLUGIN_SIZE);
          bundleSize = buffer.byteLength;
          signature = await checkBundleSignature({
            directoryUrl,
            configuredRootKeys: configManager.get<string>('extensionDirectoryRootKeys'),
            requirePostQuantum: requirePostQuantumFromConfig(configManager.get<string>('extensionDirectoryRequirePostQuantum')),
            slug,
            version: preview.version,
            kind: type,
            bytes: buffer,
            headers: bundleRes.headers,
          });
          // Opening the preview must not inflate an arbitrary bundle in
          // full: every read goes through the capped package reader.
          const pkg = await openPackage(buffer, type);
          try {
            manifest = await readManifest(pkg);
          } catch (err) {
            bundleError = err instanceof Error ? err.message : 'Invalid manifest.json in bundle';
          }

          if (manifest) {
            const name = type === 'theme'
              ? 'theme.css'
              : (typeof manifest.entrypoint === 'string' && manifest.entrypoint) || 'index.js';
            const content = await readText(pkg, name);
            if (content !== null) {
              sourcePreview = {
                name,
                content: content.length > MAX_PREVIEW_SOURCE_LEN
                  ? content.slice(0, MAX_PREVIEW_SOURCE_LEN)
                  : content,
                truncated: content.length > MAX_PREVIEW_SOURCE_LEN,
              };
            }
          }
        }
      } catch (err) {
        bundleError = err instanceof Error ? err.message : 'Failed to read bundle';
      }
    } else {
      bundleError = 'Extension has no published version';
    }

    // 4. What is installed here, and what this server still keeps.
    const installed = await installedExtensions();
    const state = installedStateOf(installed, slug, type);
    const history = await historyFor(type, slug);
    const appName = productName(configManager.get<string>('appName'));
    // What the bundle itself declares, optional permissions too: the directory's list can leave some out.
    const declared = type === 'plugin' ? declaredPermissions(manifest) : [];
    const listed = new Set((detail.permissions ?? []).map((p) => p.id));
    const unlisted = declared.filter((id) => !listed.has(id) && LOCAL_PERMISSION_TEXT[id]).map((id) => ({
      id,
      ...LOCAL_PERMISSION_TEXT[id],
      highRisk: HIGH_RISK_PERMISSIONS.has(id),
    }));
    const installedPlugin = state.installed && type === 'plugin' ? (await getPluginRegistry()).plugins.find((p) => p.id === slug) : null;
    const implicit = new Set<string>(IMPLICIT_PERMISSIONS);
    const addedPermissions = installedPlugin ? declared.filter((p) => !installedPlugin.permissions?.includes(p) && !implicit.has(p)) : [];

    return NextResponse.json(
      {
        extension: {
          ...toListing(detail, state),
          longDescription: detail.longDescription ?? null,
          newestVersion: detail.newest?.version ?? null,
          newestMinAppVersion: detail.newest?.minAppVersion ?? null,
          versions: versions.map(versionRow),
          screenshots: detail.screenshots ?? [],
          themePreviews: detail.themePreviews ?? [],
          advisories: detail.advisories ?? [],
          // The directory ships the webmail's permission texts unfilled.
          permissionDetails: [...(detail.permissions ?? []), ...unlisted].map((p) => withAppName(p, appName) as typeof p),
          source: detail.source,
          createdAt: detail.createdAt ?? null,
          updatedAt: detail.updatedAt ?? null,
        },
        preview: preview
          ? { version: preview.version, channel: preview.channel, yanked: preview.yanked, minAppVersion: preview.minAppVersion, maxAppVersion: preview.maxAppVersion }
          : null,
        // The version an install link asked for, when the directory no
        // longer has it; the page says so instead of silently showing another.
        requestedVersionMissing: requested && !requestedRow ? requested : null,
        bundle: {
          manifest,
          addedPermissions,
          source: sourcePreview,
          size: bundleSize,
          error: bundleError,
          signature,
        },
        ...state,
        history,
        channel,
        appVersion: APP_VERSION || null,
        directoryUrl,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    logger.error('Marketplace preview error', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return NextResponse.json(
      { error: 'Failed to load preview' },
      { status: 502 },
    );
  }
}
