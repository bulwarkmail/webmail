import { createHmac } from 'node:crypto';
import { getSessionSecret } from '@/lib/auth/session-secret';
import { NextResponse } from 'next/server';
import { readJsonBody } from '@/lib/api/json-body';
import { adminConfigDocs } from '@/lib/admin/admin-store';
import { auditLog } from '@/lib/admin/audit';
import { configWriteErrorResponse } from '@/lib/admin/config-read-only-response';
import { ACCESS_FILE, delegatedPermissions, enabled, readAccess, type DelegationReview } from '@/lib/admin/delegation';
import { rolePermissions, roleName } from '@/lib/admin/permissions';
import { assertWritable } from '@/lib/admin/paths';
import { adminActor, getClientIP, requireAdminAuth } from '@/lib/admin/session';
import { storeUnavailableResponse } from '@/lib/admin/store-unavailable-response';

const headers = { 'Cache-Control': 'no-store' };
const failure = (error: string, status: number) => NextResponse.json({ error }, { status, headers });

/** Preview a version-bound batch, then confirm the same decisions and reason.
 * Keep the evidence and removals in a single compare-and-swap write. */
export async function POST(request: Request) {
  try {
    const auth = await requireAdminAuth(request);
    if ('error' in auth) return auth.error;
    if (!enabled()) return failure('Delegation is disabled', 404);
    const reviewer = adminActor(auth.payload);
    if (!reviewer) return failure('Reviewer identity unavailable', 403);
    const input = await readJsonBody(request);
    if (typeof input?.version !== 'string' || typeof input.reason !== 'string' ||
        !input.reason.trim() || input.reason.length > 500 || !Array.isArray(input.decisions) ||
        !input.decisions.length || input.decisions.length > 50) return failure('Invalid review', 400);
    const { policy, version, reviews } = await readAccess();
    const reason = input.reason.trim();
    const requested = new Map<string, 'retain' | 'revoke'>();
    for (const item of input.decisions) {
      if (typeof item?.id !== 'string' || requested.has(item.id) ||
          !['retain', 'revoke'].includes(item.decision)) return failure('Invalid decision', 400);
      requested.set(item.id, item.decision);
    }
    const secret = getSessionSecret();
    if (!secret) return failure('Review confirmation unavailable', 503);
    const id = createHmac('sha256', secret).update('bulwark-delegation-review-v1:')
      .update(JSON.stringify([input.version, reviewer, reason, [...requested]])).digest('hex');
    const previous = reviews.find(r => r.id === id);
    if (previous && input.confirm === id) return NextResponse.json({ saved: true, review: previous }, { headers });
    const conflict = () => failure('Assignments changed. Reload before reviewing access.', 409);
    if (version !== input.version) return conflict();
    const decisions = policy.assignments.filter(a => requested.has(a.id)).map(assignment => ({
      assignment, decision: requested.get(assignment.id)!,
      roleName: roleName(policy, assignment.role),
      permissions: delegatedPermissions.filter(p => rolePermissions(policy, assignment.role).includes(p)),
    }));
    if (decisions.length !== requested.size) return failure('Unknown assignment', 400);
    if (input.confirm === undefined) return NextResponse.json({ saved: false, id, decisions }, { headers });
    if (input.confirm !== id) return failure('Preview this review before confirming', 409);
    assertWritable('save delegated access review');
    const review: DelegationReview = { id, reviewer, reason, reviewedAt: Math.floor(Date.now() / 1000), decisions };
    const assignments = policy.assignments.filter(a => requested.get(a.id) !== 'revoke');
    const next = { ...policy, assignments, reviews: [review, ...reviews].slice(0, 20) };
    const written = await adminConfigDocs().put(ACCESS_FILE, JSON.stringify(next), { ifVersion: version });
    if (!written.ok) return conflict();
    await auditLog('roles.review', {
      reviewId: id, reviewed: decisions.length, revoked: policy.assignments.length - assignments.length,
    }, getClientIP(request), reviewer);
    return NextResponse.json({ saved: true, review }, { headers });
  } catch (error) {
    return configWriteErrorResponse(error) ?? storeUnavailableResponse(error) ?? failure('Could not save access review', 500);
  }
}
