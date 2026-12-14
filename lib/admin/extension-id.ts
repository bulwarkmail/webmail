/**
 * A plugin or theme id: lower-case letters, digits and inner hyphens, at
 * least two characters. Ids name stored files and URL segments, so nothing
 * that could climb out of a folder fits.
 */
export const EXTENSION_ID_RE = /^[a-z0-9][a-z0-9-]*[a-z0-9]$/;

/** An extension id and bundle hash as the plugin approvals take them. */
export function isApprovalPluginId(s: unknown): s is string {
  return typeof s === 'string' && EXTENSION_ID_RE.test(s) && s.length <= 64;
}

export function isApprovalBundleHash(s: unknown): s is string {
  return typeof s === 'string' && /^[a-f0-9]{16,128}$/i.test(s);
}
