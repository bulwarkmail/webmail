import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAuth, getClientIP } from '@/lib/admin/session';
import { auditLog } from '@/lib/admin/audit';
import { storeUnavailableResponse } from '@/lib/admin/store-unavailable-response';
import {
  getTheme,
  getThemeRegistry,
  saveTheme,
  deleteTheme as removeTheme,
  themeCSSResolver,
  type ServerTheme,
} from '@/lib/admin/plugin-registry';
import { forgetExtensionInPolicy } from '@/lib/admin/extension-cleanup';
import { keptVersions, listHistory } from '@/lib/admin/extension-history';
import { grantsAdded, grantsOf } from '@/lib/admin/extension-grants';

import { readThemePackage } from '@/lib/extension-package';
import { configWriteErrorResponse } from '@/lib/admin/config-read-only-response';
import { readJsonBody } from '@/lib/api/json-body';
import { internalServerError, invalidJsonBody } from '@/lib/api/responses';

/**
 * GET /api/admin/themes - List all admin-managed themes
 */
export async function GET(request: NextRequest) {
  try {
    const result = await requireAdminAuth(request);
    if ('error' in result) return result.error;

    const registry = await getThemeRegistry();
    const themes = await Promise.all(registry.themes.map(async t => ({
      ...t,
      ...keptVersions(await listHistory('theme', t.id).catch(() => [])),
    })));
    return NextResponse.json(themes, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    const unavailable = storeUnavailableResponse(error);
    if (unavailable) return unavailable;
    return internalServerError('Theme list error', error);
  }
}

/**
 * POST /api/admin/themes - Upload and install a theme ZIP
 *
 * With the form field `review=1` nothing is saved: the answer says what the
 * package is and whether it brings a skin the installed version doesn't
 * have, which the page asks about first, as for a theme from the marketplace.
 */
export async function POST(request: NextRequest) {
  try {
    const result = await requireAdminAuth(request);
    if ('error' in result) return result.error;

    const ip = getClientIP(request);
    const formData = await request.formData();
    const file = formData.get('file') as File | null;

    if (!file) {
      return NextResponse.json({ error: 'Missing file' }, { status: 400 });
    }

    const read = await readThemePackage(await file.arrayBuffer(), {
      resolveExtends: await themeCSSResolver(),
    });
    if (!read.valid || !read.manifest) {
      return NextResponse.json({ error: read.errors.join('; ') }, { status: 400 });
    }
    const { manifest, css, skin, warnings } = read;

    const existing = await getTheme(manifest.id);
    if (formData.get('review') === '1') {
      return NextResponse.json({
        review: {
          name: manifest.name,
          version: manifest.version,
          ...(existing ? { installedVersion: existing.version } : {}),
          added: grantsAdded(grantsOf(existing), { skin: skin !== null }),
        },
      });
    }
    const now = new Date().toISOString();
    const theme: ServerTheme = {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      author: manifest.author,
      description: manifest.description || '',
      variants: manifest.variants,
      ...(manifest.layout ? { layout: manifest.layout } : {}),
      enabled: existing?.enabled ?? true,
      ...(existing?.forceEnabled !== undefined ? { forceEnabled: existing.forceEnabled } : {}),
      installedAt: existing?.installedAt ?? now,
      updatedAt: now,
      source: { kind: 'upload' },
    };

    await saveTheme(theme, css, skin);
    await auditLog('theme.install', { id: theme.id, name: theme.name, version: theme.version, warnings }, ip);

    return NextResponse.json({ theme, warnings });
  } catch (error) {
    const readOnly = configWriteErrorResponse(error);
    if (readOnly) return readOnly;
    return internalServerError('Theme install error', error);
  }
}

/**
 * PATCH /api/admin/themes - Update theme metadata (enable/disable)
 * Body: { id: string, enabled: boolean }
 */
export async function PATCH(request: NextRequest) {
  try {
    const result = await requireAdminAuth(request);
    if ('error' in result) return result.error;

    const ip = getClientIP(request);
    const json = await readJsonBody(request);
    if (json == null) return invalidJsonBody();
    const { id, enabled, forceEnabled } = json;

    if (!id || typeof id !== 'string') {
      return NextResponse.json({ error: 'Missing theme id' }, { status: 400 });
    }
    if (typeof enabled !== 'boolean' && typeof forceEnabled !== 'boolean') {
      return NextResponse.json({ error: 'enabled or forceEnabled must be a boolean' }, { status: 400 });
    }

    const updates: { enabled?: boolean; forceEnabled?: boolean } = {};
    if (typeof enabled === 'boolean') updates.enabled = enabled;
    if (typeof forceEnabled === 'boolean') updates.forceEnabled = forceEnabled;

    const { updateThemeMeta } = await import('@/lib/admin/plugin-registry');
    const updated = await updateThemeMeta(id, updates);
    if (!updated) {
      return NextResponse.json({ error: 'Theme not found' }, { status: 404 });
    }

    await auditLog('theme.update', { id, ...updates }, ip);
    return NextResponse.json({ theme: updated });
  } catch (error) {
    const readOnly = configWriteErrorResponse(error);
    if (readOnly) return readOnly;
    return internalServerError('Theme update error', error);
  }
}

/**
 * DELETE /api/admin/themes - Remove a theme
 * Body: { id: string }
 */
export async function DELETE(request: NextRequest) {
  try {
    const result = await requireAdminAuth(request);
    if ('error' in result) return result.error;

    const ip = getClientIP(request);
    const json = await readJsonBody(request);
    if (json == null) return invalidJsonBody();
    const { id } = json;

    if (!id || typeof id !== 'string') {
      return NextResponse.json({ error: 'Missing theme id' }, { status: 400 });
    }

    const removed = await removeTheme(id);
    if (!removed) {
      return NextResponse.json({ error: 'Theme not found' }, { status: 404 });
    }
    await forgetExtensionInPolicy('theme', id);

    await auditLog('theme.delete', { id }, ip);
    return NextResponse.json({ success: true });
  } catch (error) {
    const readOnly = configWriteErrorResponse(error);
    if (readOnly) return readOnly;
    return internalServerError('Theme delete error', error);
  }
}
