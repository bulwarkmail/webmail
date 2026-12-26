import { stat } from 'node:fs/promises';
import path from 'node:path';

/**
 * The folders under public/ whose files never change under their name: the
 * plugin sandbox's hashed chunks, and the store's database engine and pdf.js'
 * data in folders named after their version. A browser and any cache on the way may keep them
 * for a year.
 */
const VERSIONED_FOLDER = /^\/(?:plugin-sandbox-assets|sqlite3mc|pdfjs)\//;

/**
 * How the answer for `routePath` (decoded, without the base path) may be
 * cached, or null when it isn't in one of those folders. Only a file that is
 * there may be kept: while instances of two versions run next to each other,
 * one of them doesn't have the other's files yet, and a "not found" kept for
 * a year would outlast that.
 */
export async function versionedAssetCacheControl(routePath: string): Promise<string | null> {
  if (!VERSIONED_FOLDER.test(routePath)) return null;
  // A path that isn't written plainly (a "..", from an escaped slash) names no asset.
  const plain = path.posix.normalize(routePath) === routePath;
  const exists = plain && await stat(path.join(process.cwd(), 'public', routePath)).then((s) => s.isFile(), () => false);
  return exists ? 'public, max-age=31536000, immutable' : 'no-store';
}
