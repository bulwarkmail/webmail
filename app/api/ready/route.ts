import { NextResponse } from 'next/server';
import { bootState, getStore, localBootState } from '@/lib/shared-store';

export const dynamic = 'force-dynamic';

/**
 * Readiness probe (#1066), separate from the liveness probe /api/health.
 *
 * 200 when this instance can serve: with local files, once the admin boot
 * (config, admin password, session secret) finished, which it never does
 * while an admin config file can't be read (`config-unreadable`, which the
 * host update agent in deploy/agent rolls back on); with a shared store,
 * once boot finished and the store answered a ping within a second. 503
 * otherwise, with the reason in `state`. Mail server reachability is not
 * part of it: a Stalwart outage must not hold up an update or a rollout
 * (that is /api/health/ready).
 *
 * Kubernetes: readinessProbe here, livenessProbe on /api/health. A store
 * outage then takes pods out of the Service without restarting them.
 *
 * Anyone may ask, so the answer doesn't name the machine; the log lines do.
 *
 * The ping result is reused for a second, so probes can't flood the store.
 */

const CACHE_MS = 1000;
let last: { at: number; ok: boolean } | null = null;

async function storeAnswers(): Promise<boolean> {
  if (last && Date.now() - last.at < CACHE_MS) return last.ok;
  let ok = true;
  try {
    await getStore().ping(1000);
  } catch {
    ok = false;
  }
  last = { at: Date.now(), ok };
  return ok;
}

async function readiness(): Promise<{ status: number; body: Record<string, unknown> }> {
  const store = getStore();
  const state = bootState();
  if (state !== 'ready') {
    return { status: 503, body: { ready: false, store: store.mode, state } };
  }
  if (store.mode === 'local') {
    const local = localBootState();
    if (local !== 'done') return { status: 503, body: { ready: false, store: 'local', state: local === 'failed' ? 'boot-failed' : 'starting' } };
    return { status: 200, body: { ready: true, store: 'local' } };
  }
  if (!(await storeAnswers())) {
    return { status: 503, body: { ready: false, store: store.mode, state: 'store-down' } };
  }
  return { status: 200, body: { ready: true, store: store.mode } };
}

export async function GET() {
  const { status, body } = await readiness();
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function HEAD() {
  const { status } = await readiness();
  return new NextResponse(null, { status, headers: { 'Cache-Control': 'no-store' } });
}
