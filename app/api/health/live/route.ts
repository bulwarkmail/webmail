import { NextResponse } from 'next/server';
import { noStore } from '@/lib/api/no-store';

export const dynamic = 'force-dynamic';

/**
 * Liveness: 200 while the process answers. Nothing else is checked, so a
 * Stalwart or store outage never makes an orchestrator restart Bulwark.
 * Readiness is /api/health/ready. https://bulwarkmail.org/docs/deployment/monitoring#health
 */
export const GET = noStore(function GET() {
  return NextResponse.json({ status: 'ok' });
});

export const HEAD = noStore(function HEAD() {
  return new NextResponse(null, { status: 200 });
});
