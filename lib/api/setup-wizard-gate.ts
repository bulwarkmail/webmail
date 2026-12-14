import { NextResponse } from 'next/server';
import { detectSetupState } from '@/lib/setup/state';
import { wizardSessionRefusal } from '@/lib/setup/session';

/**
 * Gate of the setup wizard's routes: 404 once setup is over, then 401
 * without a wizard session (503 while it can't be checked); null when the
 * request may go on.
 */
export async function setupWizardRefusal(): Promise<NextResponse | null> {
  if (detectSetupState() !== 'bootstrap') {
    return NextResponse.json({ error: 'Setup is not active' }, { status: 404 });
  }
  return wizardSessionRefusal();
}
