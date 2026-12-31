import { readFileSync } from 'node:fs';
import path from 'node:path';

export interface MixedBuild {
  /** The version of the compiled code, which is what runs. */
  running: string;
  /** The version the other files in the program folder are from. */
  installed: string;
}

/**
 * Set when the program folder holds files of two releases. `cp -r new/*`
 * skips the hidden `.next` folder, so after such an update VERSION and
 * package.json are new while the old compiled code keeps running (#2662).
 * Null when they match or VERSION can't be read.
 */
export function mixedBuild(
  running: string = (process.env.NEXT_PUBLIC_APP_VERSION || '').trim(),
  dir: string = process.cwd(),
): MixedBuild | null {
  // A dev server compiles what is there and may announce another version (next.config.ts).
  if (!running || process.env.NODE_ENV === 'development') return null;
  let installed: string;
  try {
    installed = readFileSync(path.join(/* turbopackIgnore: true */ dir, 'VERSION'), 'utf-8').trim();
  } catch {
    return null;
  }
  return installed && installed !== running ? { running, installed } : null;
}
