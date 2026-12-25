const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/** A host name we may look up: public-looking, lower case, no trailing dot. */
export function publicDomain(domain: string | null | undefined): string | null {
  const lower = domain?.trim().toLowerCase().replace(/\.$/, '');
  if (!lower || lower.length > 253 || !DOMAIN_RE.test(lower)) return null;
  // Names a local resolver may answer for the LAN rather than the outside.
  if (/(^|\.)(localhost|local|internal|lan|home|arpa)$/.test(lower)) return null;
  return lower;
}
