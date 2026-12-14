import { NextResponse } from 'next/server';
import { isPluginSigningError } from './plugin-bundle-signatures';

/**
 * An install or update that could not be signed (PluginSigningError): 503
 * with the reason and what to do, so the admin sees it where they installed.
 * Nothing was installed.
 */
export function pluginSigningErrorResponse(error: unknown): NextResponse | null {
  if (!isPluginSigningError(error)) return null;
  return NextResponse.json({ error: (error as Error).message, code: 'plugin-signing-failed' }, { status: 503 });
}
