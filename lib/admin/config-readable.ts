import { readFile } from 'node:fs/promises';
import { errorMessage } from '@/lib/error-message';
import { logger } from '@/lib/logger';
import { bootState, isSharedMode, setBootState } from '@/lib/shared-store';
import { getConfigPath, isConfigReadOnly } from './paths';

/**
 * The files the admin writes. A missing one is normal (a fresh install, no
 * policy saved yet); one that exists and can't be read is not.
 */
const ADMIN_CONFIG_FILES = ['config.json', 'policy.json', 'admin.json'] as const;

const RETRY_MS = 5_000;

export interface UnreadableConfigFile {
  file: string;
  reason: string;
}

/** The first admin config file that exists but can't be read or isn't a JSON object, or null. */
export async function findUnreadableAdminConfig(): Promise<UnreadableConfigFile | null> {
  for (const name of ADMIN_CONFIG_FILES) {
    const file = getConfigPath(name);
    try {
      const data: unknown = JSON.parse(await readFile(file, 'utf-8'));
      if (typeof data !== 'object' || data === null || Array.isArray(data)) return { file, reason: 'not a JSON object' };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      // V8 quotes the text around a syntax error, and these files hold secrets.
      return { file, reason: error instanceof SyntaxError ? 'not valid JSON' : errorMessage(error) };
    }
  }
  return null;
}

/**
 * Holds the boot while an admin config file can't be read (#2268). Going on
 * would drop every setting, the policy and the admin password, and show the
 * setup wizard on an install that is set up. Meanwhile the boot state is
 * "config-unreadable": /api/ready answers 503 with it, so an update to a
 * release that can't read the config is rolled back, and the proxy serves
 * nothing else (lib/shared-store/boot-gate.ts). The files are looked at again
 * every few seconds, so a repaired one needs no restart.
 *
 * With a shared store the config lives there, except when it is read-only
 * and read from the mounted files.
 */
export async function waitForReadableAdminConfig(): Promise<void> {
  if (isSharedMode() && !isConfigReadOnly()) return;
  let unreadable = await findUnreadableAdminConfig();
  if (!unreadable) return;
  const before = bootState();
  setBootState('config-unreadable');
  let logged = '';
  while (unreadable) {
    const what = `${unreadable.file}: ${unreadable.reason}`;
    if (what !== logged) {
      logger.error(
        `Cannot read the admin configuration, so Bulwark serves nothing until it can. ${what}. ` +
        `Check the file and that user id ${process.getuid?.() ?? 'of this process'} may read it.`,
      );
      logged = what;
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    unreadable = await findUnreadableAdminConfig();
  }
  logger.info('The admin configuration can be read again');
  setBootState(before);
}
