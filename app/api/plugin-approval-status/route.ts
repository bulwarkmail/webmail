import { NextRequest, NextResponse } from 'next/server';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { configManager } from '@/lib/admin/config-manager';
import { cookies } from 'next/headers';
import { decryptSession, sessionAuthHeader } from '@/lib/auth/crypto';
import { sessionCookieName } from '@/lib/auth/session-cookie';
import { readCurrentStalwartAuthContext, rememberedSessionPastMaxAge } from '@/lib/stalwart/auth-context';
import { requestChecks } from '@/lib/stalwart/credential-liveness';
import { slotLoginLiveness } from '@/lib/stalwart/credentials';
import { isInstanceServer } from '@/lib/auth/instance-details';
import { MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';
import { storedDataUnavailableResponse } from '@/lib/stored-data-errors';
import {
  ApprovalLimitError,
  getApprovalStatus,
  requestApproval,
  saveApprovalBundle,
  withdrawApproval,
  type ApprovalEntry,
} from '@/lib/admin/plugin-approvals';
import { ExtensionPackageError, packageHash, readPluginPackage } from '@/lib/extension-package';
import { MAX_PLUGIN_SIZE } from '@/lib/plugin-types';
import { isApprovalBundleHash, isApprovalPluginId } from '@/lib/admin/extension-id';
import { internalServerError } from '@/lib/api/responses';
import { readBodyCapped } from '@/lib/security/capped-body';
import { noStore } from '@/lib/api/no-store';

/**
 * GET /api/plugin-approval-status?pluginId=X&bundleHash=Y
 *
 * Any logged-in user may query the server-side approval state for a plugin
 * they want to enable. The client uses this BEFORE running `enablePlugin`
 * when the `requirePluginApproval` policy is set.
 *
 * POST same path with the plugin ZIP as multipart `file` creates a pending
 * approval entry (or returns the existing one) for the package hash the
 * server computes, and keeps the ZIP for the admin to review.
 *
 * DELETE same path with ?pluginId=X&bundleHash=Y withdraws the caller's own
 * pending request: they removed the plugin before an admin decided.
 */

async function resolveUsername(request: NextRequest): Promise<string | null> {
  const cookieStore = await cookies();
  // A login the mail server refuses names nobody.
  const checks = requestChecks();
  // Nor does one at a server the user typed: it can claim any name.
  const refused = async (slot: number, login: { serverUrl: string; authHeader: string }) =>
    !(await isInstanceServer(login.serverUrl))
    || (await slotLoginLiveness(request, cookieStore, slot, login, checks)) === 'refused';
  for (let slot = 0; slot < MAX_ACCOUNT_SLOTS; slot++) {
    // The context first: a token sign-in may have claimed a bare name, and
    // only the context knows the account it resolved to. Neither counts once
    // its session is past the maximum session length.
    const ctx = await readCurrentStalwartAuthContext(cookieStore, slot, request);
    if (ctx?.username && !(await refused(slot, ctx))) return ctx.accountName ?? ctx.username;
    // The remembered session: the account the sign-in resolved, sealed in
    // it. A token login with a bare name and no account names nobody: two
    // users called `john` on different domains must not share one requester.
    const token = cookieStore.get(sessionCookieName(slot))?.value;
    if (token) {
      const sess = decryptSession(token);
      if (!sess?.username || await rememberedSessionPastMaxAge(sess, request)) continue;
      if (await refused(slot, { serverUrl: sess.serverUrl, authHeader: sessionAuthHeader(sess) })) continue;
      if (sess.accountName) return sess.accountName;
      if (sess.token !== undefined && !sess.username.includes('@')) continue;
      return sess.username;
    }
  }
  return null;
}

// The largest package plus room for the multipart framing around it.
const MAX_UPLOAD_BYTES = MAX_PLUGIN_SIZE + 64 * 1024;

export const GET = noStore(async function GET(request: NextRequest) {
  try {
    const username = await resolveUsername(request);
    if (!username) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });

    const pluginId = request.nextUrl.searchParams.get('pluginId');
    const bundleHash = request.nextUrl.searchParams.get('bundleHash');
    if (!isApprovalPluginId(pluginId) || !isApprovalBundleHash(bundleHash)) {
      return NextResponse.json({ error: 'invalid pluginId or bundleHash' }, { status: 400 });
    }
    const status = await getApprovalStatus(pluginId, bundleHash);
    return NextResponse.json(status, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    const unavailable = storedDataUnavailableResponse(err);
    if (unavailable) return unavailable;
    return internalServerError('plugin-approval-status GET', err);
  }
});

export const POST = noStore(async function POST(request: NextRequest) {
  // CSRF gate (GHSA-9mvj-98f5-9q6g): this handler acts with the caller's
  // session cookie, which SameSite=Lax still sends from a same-site page.
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  try {
    const username = await resolveUsername(request);
    if (!username) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });

    // Only take packages while users may install their own plugins and
    // those need review (GHSA-qc44-275p-gqw9): otherwise nobody asked for
    // the queue, and every request still stores a ZIP on disk.
    await configManager.ensureLoaded();
    const { features } = configManager.getPolicy();
    if (!features.pluginsEnabled || !features.pluginsUploadEnabled || !features.requirePluginApproval) {
      return NextResponse.json({ error: 'Plugin approval requests are turned off' }, { status: 403 });
    }

    // formData() buffers the whole body, and a chunked request names no
    // length: read at most what a package can be, then parse that.
    const body = await readBodyCapped(request, MAX_UPLOAD_BYTES);
    if (!body) {
      return NextResponse.json({ error: 'Plugin package too large' }, { status: 413 });
    }

    // The request carries the package itself. The admin reviews the code
    // and manifest the server read from it, and the approval is pinned to
    // the hash the server computed, not to anything the client claims.
    let file: File | null = null;
    try {
      const form = await new Response(body, {
        headers: { 'content-type': request.headers.get('content-type') ?? '' },
      }).formData();
      const value = form.get('file');
      file = value instanceof File ? value : null;
    } catch { /* not multipart */ }
    if (!file) {
      return NextResponse.json({ error: 'Send the plugin ZIP as "file"' }, { status: 400 });
    }
    if (file.size > MAX_PLUGIN_SIZE) {
      return NextResponse.json({ error: 'Plugin package too large' }, { status: 413 });
    }
    const bytes = new Uint8Array(await file.arrayBuffer());

    let pkg;
    try {
      pkg = await readPluginPackage(bytes, { appVersion: process.env.NEXT_PUBLIC_APP_VERSION });
    } catch (err) {
      if (err instanceof ExtensionPackageError) return NextResponse.json({ error: err.message }, { status: 400 });
      throw err;
    }
    const { manifest, code } = pkg;
    const hash = await packageHash(manifest, code);

    const snapshot: ApprovalEntry['manifest'] = {
      name: manifest.name,
      version: manifest.version,
      author: manifest.author,
      description: manifest.description,
      permissions: manifest.permissions,
      httpOrigins: manifest.httpOrigins,
      apiPostPaths: manifest.apiPostPaths,
      ...(manifest.credentials ? { credentials: manifest.credentials } : {}),
    };

    let entry: ApprovalEntry;
    try {
      entry = await requestApproval(manifest.id, hash, snapshot, username);
    } catch (err) {
      if (err instanceof ApprovalLimitError) return NextResponse.json({ error: err.message }, { status: 429 });
      throw err;
    }
    if (entry.status === 'pending') await saveApprovalBundle(manifest.id, hash, bytes);
    return NextResponse.json({
      pluginId: manifest.id,
      bundleHash: hash,
      status: entry.status,
      requestedAt: entry.requestedAt,
      decidedAt: entry.decidedAt,
    });
  } catch (err) {
    const unavailable = storedDataUnavailableResponse(err);
    if (unavailable) return unavailable;
    return internalServerError('plugin-approval-status POST', err);
  }
});

export const DELETE = noStore(async function DELETE(request: NextRequest) {
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  try {
    const username = await resolveUsername(request);
    if (!username) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
    const pluginId = request.nextUrl.searchParams.get('pluginId');
    const bundleHash = request.nextUrl.searchParams.get('bundleHash');
    if (!isApprovalPluginId(pluginId) || !isApprovalBundleHash(bundleHash)) {
      return NextResponse.json({ error: 'invalid pluginId or bundleHash' }, { status: 400 });
    }
    const withdrawn = await withdrawApproval(pluginId, bundleHash, username);
    return NextResponse.json({ withdrawn }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    const unavailable = storedDataUnavailableResponse(err);
    if (unavailable) return unavailable;
    return internalServerError('plugin-approval-status DELETE', err);
  }
});
