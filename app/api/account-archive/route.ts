import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { configManager } from '@/lib/admin/config-manager';
import { hasSessionSecret } from '@/lib/auth/session-secret';
import { readCurrentStalwartAuthContext } from '@/lib/stalwart/auth-context';
import { JmapAuthVerificationError, assertBasicAuthMatchesUsername, verifyJmapAuth } from '@/lib/auth/verify-jmap-auth';
import { isBasicAuthHeader } from '@/lib/auth/password-sign-in';
import { storedName } from '@/lib/auth/stored-name';
import { loginClientAddress } from '@/lib/auth/client-address';
import { acquireStoredCredential } from '@/lib/stalwart/stored-credential-budget';
import { parseJmapServers, resolveTrustedJmapUrl } from '@/lib/admin/jmap-servers';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';
import { archiveIdentity, parseArchiveEnvelope, ARCHIVE_MAX_BYTES, type ArchiveOwner } from '@/lib/account-archive';
import { deleteArchive, loadArchive, saveArchive } from '@/lib/account-archive-storage';
import { isStoreUnavailable } from '@/lib/stored-data-errors';

export const runtime = 'nodejs';

const reply = (data: unknown, status = 200) => NextResponse.json(data, {
  status, headers: { 'Cache-Control': 'no-store' },
});

/** A shared store that can't be reached is a 503 the client retries; nothing was written. */
const storageFailed = (error: unknown) => isStoreUnavailable(error)
  ? NextResponse.json({ error: 'storage_unavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '10' } })
  : reply({ error: 'storage_failed' }, 500);

/**
 * The owner whose archive this request may touch, or the response refusing it.
 *
 * A session cookie alone is not enough: cookies for admin-configured servers
 * can outlive the credential inside them. So the credential in the matching
 * slot is checked against the mail server on every call, and listing is held
 * to the same rule as writing, since the ciphertext is what an offline
 * password guess would need.
 */
async function verifiedOwner(request: NextRequest): Promise<(ArchiveOwner & { renamed?: boolean }) | NextResponse> {
  await configManager.ensureLoaded();
  if (!configManager.getPolicy().features.accountArchiveEnabled || !hasSessionSecret()) return reply({ error: 'disabled' }, 404);
  const denied = reply({ error: 'owner_signin_required' }, 403);
  let claimed: string;
  try {
    claimed = archiveIdentity({
      username: request.headers.get('x-archive-username') ?? '',
      serverUrl: request.headers.get('x-archive-server') ?? '',
    });
  } catch { return denied; }
  const store = await cookies();
  for (let slot = 0; slot < MAX_ACCOUNT_SLOTS; slot++) {
    // None past the maximum session length.
    const ctx = await readCurrentStalwartAuthContext(store, slot, request);
    if (!ctx) continue;
    try { if (archiveIdentity(ctx) !== claimed) continue; } catch { continue; }
    try {
      // The cookie's own username, not the header's: the two may differ in case.
      assertBasicAuthMatchesUsername(ctx.authHeader, ctx.username);
      const trusted = resolveTrustedJmapUrl(ctx.serverUrl,
        configManager.get<string>('jmapServerUrl', ''),
        parseJmapServers(configManager.get<unknown>('jmapServers', [])));
      // Held to the stored-credential budget like every other replay of the
      // cookie's credential, requests that overlap included.
      const pass = await acquireStoredCredential(ctx.authHeader);
      if (!pass) return denied;
      try {
        await verifyJmapAuth(ctx.serverUrl, ctx.authHeader, { trusted: !!trusted, clientIp: loginClientAddress(request) });
      } catch (error) {
        if (error instanceof JmapAuthVerificationError && error.upstreamStatus !== undefined) pass.answered(error.upstreamStatus);
        else pass.failed();
        throw error;
      }
      pass.answered(200);
    } catch {
      return denied;
    }
    // The browser seals the list with the name typed at the sign-in. A password
    // proves that name; for a token the mail server's own counts.
    if (isBasicAuthHeader(ctx.authHeader)) return { username: ctx.username, serverUrl: ctx.serverUrl };
    const stored = await storedName({ ...ctx, slot }, request);
    if (stored === 'unavailable') return reply({ error: 'storage_unavailable' }, 503);
    if (!stored) return reply({ error: 'disabled' }, 404);
    return { username: stored.name, serverUrl: ctx.serverUrl, renamed: stored.renamed };
  }
  return denied;
}

export async function GET(request: NextRequest) {
  const owner = await verifiedOwner(request);
  if (owner instanceof NextResponse) return owner;
  try { return reply({ envelope: await loadArchive(owner), ...(owner.renamed ? { renamed: true } : {}) }); }
  catch (error) { return storageFailed(error); }
}

export async function PUT(request: NextRequest) {
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  const owner = await verifiedOwner(request);
  if (owner instanceof NextResponse) return owner;
  if (Number(request.headers.get('content-length') ?? 0) > ARCHIVE_MAX_BYTES) return reply({ error: 'too_large' }, 413);
  let envelope;
  try {
    const text = await request.text();
    if (text.length > ARCHIVE_MAX_BYTES) return reply({ error: 'too_large' }, 413);
    envelope = parseArchiveEnvelope((JSON.parse(text) as { envelope?: unknown })?.envelope);
  } catch { return reply({ error: 'invalid_archive' }, 400); }
  try { await saveArchive(owner, envelope); return reply({ ok: true }); }
  catch (error) { return storageFailed(error); }
}

export async function DELETE(request: NextRequest) {
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  const owner = await verifiedOwner(request);
  if (owner instanceof NextResponse) return owner;
  try { await deleteArchive(owner); return reply({ ok: true }); }
  catch (error) { return storageFailed(error); }
}
