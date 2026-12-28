/**
 * Node.js 26.0.0 to 26.15.0 corrupt memory while reading some JSON
 * (CVE-2026-143945, fixed in 26.15.1), and every API route reads JSON from
 * outside. The release images bring their own Node; installs from the
 * tarball or the source run on the host's.
 */
export function isUnsafeNode(version: string): boolean {
  const m = /^v?26\.(\d+)\.(\d+)/.exec(version);
  if (!m) return false;
  const minor = Number(m[1]);
  return minor < 15 || (minor === 15 && Number(m[2]) === 0);
}

/** The version of the Node this server runs on when it is an unsafe one, else null. */
export function unsafeNodeVersion(versions: { node?: string; electron?: string } = process.versions): string | null {
  // Electron has its own V8, whatever Node version it names.
  if (versions.electron || !versions.node) return null;
  return isUnsafeNode(versions.node) ? versions.node : null;
}
