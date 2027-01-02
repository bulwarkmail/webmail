import type { JmapServerEntry } from '@/lib/admin/jmap-servers';

/**
 * A `jmapServers` entry as the setup wizard and the admin page edit it: the
 * domains as one line of text. The server parses what they save again
 * (parseJmapServers).
 */
export interface JmapServerRow {
  id: string;
  label: string;
  url: string;
  domains: string;
}

/** Domains as typed into a row: separated by commas or spaces, in lower case. */
export function parseDomainList(text: string): string[] {
  return text
    .split(/[,\s]+/)
    .map((domain) => domain.trim().toLowerCase())
    .filter(Boolean);
}

/** A stored entry's domains as a row shows them. */
export function formatDomainList(domains: readonly unknown[] | undefined): string {
  return (domains ?? []).filter((domain): domain is string => typeof domain === 'string').join(', ');
}

/** The id, label, URL and domains of a typed row; null while it has no id or URL. */
export function rowToServerEntry(row: JmapServerRow): Pick<JmapServerEntry, 'id' | 'label' | 'url' | 'domains'> | null {
  const id = row.id.trim();
  const url = row.url.trim().replace(/\/+$/, '');
  if (!id || !url) return null;
  const domains = parseDomainList(row.domains);
  return {
    id,
    label: row.label.trim() || id,
    url,
    ...(domains.length > 0 ? { domains } : {}),
  };
}

/**
 * Which OAuth client an entry's secret belongs to: the client id at its
 * provider, which is the issuer or, without one, the mail server. A stored
 * secret stays with that client only (withStoredClientSecrets).
 */
export function oauthClientOf(entry: { url?: unknown; clientId?: unknown; issuerUrl?: unknown }): string {
  const text = (value: unknown) => (typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '');
  return JSON.stringify([text(entry.clientId), text(entry.issuerUrl) || text(entry.url)]);
}
