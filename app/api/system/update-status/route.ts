import { NextRequest, NextResponse } from 'next/server';
import { checkOnce, freshStatus, loadState } from '@/lib/version-check';
import { canSeeInstanceDetails } from '@/lib/auth/instance-details';
import { storedDataUnavailableResponse } from '@/lib/stored-data-errors';
import { agentWillInstall } from '@/lib/updater/notice';

// Public endpoint that returns the latest cached update status. Fed by the
// background scheduler started in instrumentation.node.ts; in production we
// never trigger a fresh upstream fetch from this route so an unauthenticated
// client can't use it to amplify traffic to the version server.
//
// In development we force a fresh fetch on every hit so changes to the
// version server's overrides take effect on the next page reload instead of
// requiring a dev-server restart. The 5s upstream timeout in fetchStatus
// caps the worst-case latency added to a dev reload.
export async function GET(request: NextRequest) {
  let state;
  try {
    if (process.env.NODE_ENV === 'development') {
      await checkOnce({ reason: 'dev-reload' });
    }
    state = await loadState();
  } catch (err) {
    // The shared store is down: the banner stays as the browser has it.
    const unavailable = storedDataUnavailableResponse(err, { 'Cache-Control': 'no-store' });
    if (unavailable) return unavailable;
    throw err;
  }
  // freshStatus drops a status persisted by an earlier build - after an
  // upgrade it would still advertise the version we just upgraded from (#913).
  let status = freshStatus(state);

  // Visitors who are not signed in get no status: the running version and a
  // pending security update tell an attacker which hole is still open.
  if (status && !(await canSeeInstanceDetails(request))) status = null;

  // The host's update agent installs normal releases in its maintenance
  // window: no notice for those. Security and deprecation notices stay.
  if (status && (await agentWillInstall(status))) status = null;

  return NextResponse.json(
    {
      status,
      lastCheckedAt: state.lastCheckedAt,
      lastSuccessAt: state.lastSuccessAt,
    },
    {
      headers: {
        'Cache-Control': 'no-store',
      },
    },
  );
}
