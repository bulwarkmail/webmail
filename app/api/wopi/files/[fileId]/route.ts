import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { decodeFileNodeName } from '@/lib/jmap/filenode-name';
import { getWopiFileNode } from '@/lib/wopi/files';
import { mayEditContent } from '@/lib/jmap/filenode-rights';
import { wopiContext } from '@/lib/wopi/request';
import { ALL_DEVICE_LIMITS } from '@/lib/admin/organisation-policy';
import { serverDevicePolicy, wopiDeviceInfo } from '@/lib/admin/server-device-policy';
import { noStore } from '@/lib/api/no-store';

/**
 * WOPI CheckFileInfo + file-level operations (#425).
 *
 * Called by the WOPI client (Collabora/OnlyOffice/EuroOffice) server-to-server
 * with the access token minted by /api/wopi/launch - there is no session
 * cookie on these requests.
 */

/**
 * ONLYOFFICE treats a document the user may not edit as forced into view
 * mode and warns about it ("Error code: -103" on 9.1), even when the document
 * was opened through the view action. UserCanReview keeps it off that path,
 * and with SupportsReviewing false it grants nothing (#1187).
 */
const VIEW_ONLY_INFO = { UserCanReview: true, SupportsReviewing: false };

/** GET = CheckFileInfo */
export const GET = noStore(async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ fileId: string }> },
) {
  try {
    const { fileId: documentId } = await params;
    const auth = await wopiContext(request, documentId);
    if (!auth) {
      return NextResponse.json({ error: 'Invalid access token' }, { status: 401 });
    }

    const { payload } = auth;
    // Organisation > Devices, enforced by the editor itself: no print, no
    // export or save-a-copy, the watermark. Resolved for this login on the server.
    const devices = await serverDevicePolicy({
      serverUrl: payload.serverUrl,
      authHeader: payload.authHeader,
      username: payload.username,
      trusted: auth.ctx.trusted,
    }).then((policy) => wopiDeviceInfo(policy, payload.username), () => wopiDeviceInfo(ALL_DEVICE_LIMITS, payload.username));
    if (payload.kind === 'attachment') {
      // Mail attachments open read-only (#1047): the blob is immutable, so
      // its id doubles as the version and there is nothing to save back to.
      return NextResponse.json({
        BaseFileName: payload.name || 'attachment',
        Size: payload.size ?? 0,
        OwnerId: payload.username,
        UserId: payload.username,
        UserFriendlyName: payload.username,
        UserCanWrite: false,
        ReadOnly: true,
        UserCanNotWriteRelative: true,
        SupportsUpdate: false,
        SupportsLocks: false,
        ...VIEW_ONLY_INFO,
        Version: payload.fileId,
        PostMessageOrigin: payload.postMessageOrigin || payload.origin,
        ...devices,
      });
    }

    const node = await getWopiFileNode(auth.ctx, payload.accountId, payload.fileId);
    if (!node || !node.blobId) {
      return NextResponse.json({ error: 'File not found' }, { status: 404 });
    }

    // As it is now: a share can be made read-only after the token was minted.
    const canWrite = auth.payload.canWrite && mayEditContent(node);
    return NextResponse.json({
      BaseFileName: decodeFileNodeName(node.name),
      Size: node.size,
      OwnerId: auth.payload.username,
      UserId: auth.payload.username,
      UserFriendlyName: auth.payload.username,
      UserCanWrite: canWrite,
      UserCanNotWriteRelative: true,
      SupportsUpdate: true,
      SupportsLocks: false,
      ...(canWrite ? {} : VIEW_ONLY_INFO),
      LastModifiedTime: node.modified,
      Version: node.blobId,
      PostMessageOrigin: auth.payload.postMessageOrigin || auth.payload.origin,
      ...devices,
    });
  } catch (error) {
    logger.error('WOPI CheckFileInfo failed', {
      error: error instanceof Error ? error.message : 'Unknown',
    });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
});

const LOCK_OPERATIONS = new Set(['LOCK', 'UNLOCK', 'REFRESH_LOCK', 'GET_LOCK']);

/**
 * POST = lock operations. FileNodes have no lock concept to map these onto,
 * so they are acknowledged as no-ops (CheckFileInfo advertises
 * SupportsLocks: false; well-behaved clients don't send them at all).
 */
export const POST = noStore(async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ fileId: string }> },
) {
  const { fileId: documentId } = await params;
  const auth = await wopiContext(request, documentId);
  if (!auth) {
    return NextResponse.json({ error: 'Invalid access token' }, { status: 401 });
  }

  const operation = request.headers.get('X-WOPI-Override')?.toUpperCase() || '';
  if (LOCK_OPERATIONS.has(operation)) {
    const headers = new Headers();
    if (operation === 'GET_LOCK') headers.set('X-WOPI-Lock', '');
    return new NextResponse(null, { status: 200, headers });
  }
  return NextResponse.json({ error: 'Unsupported operation' }, { status: 501 });
});
