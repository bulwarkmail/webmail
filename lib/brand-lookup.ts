import { organizationalDomain } from '@/lib/root-domain';

/**
 * How a message's brand logo is asked for at /api/bimi. A lookup of the From
 * domain reaches the sender's own name server, as a remote picture reaches
 * its web server. So below an organisational domain (news.brand.example) the
 * From domain itself is looked up only when the message's remote content may
 * load; otherwise the server asks the organisational domain.
 *
 * - `domain`: the From domain is the organisational domain; nothing to decide.
 * - `exact`: the From domain itself may be looked up.
 * - `known`: it may not, but its own logo came in this browser before and the
 *   server has the answer.
 * - `organisation`: the organisational domain's logo.
 */
export type BrandReach = 'domain' | 'exact' | 'known' | 'organisation';

/** Whether a From domain is, as far as can be told, below an organisational domain. */
export function belowOrganisation(domain: string): boolean {
  return organizationalDomain(domain) !== domain;
}

export function brandReach(domain: string, mayLoad: boolean, seen: boolean): BrandReach {
  if (!belowOrganisation(domain)) return 'domain';
  if (mayLoad) return 'exact';
  return seen ? 'known' : 'organisation';
}

/** The query of /api/bimi. Each reach has an address of its own, so the browser's cache keeps the answers apart. */
export function brandQuery(domain: string, reach: BrandReach): string {
  const flag = reach === 'exact' ? '&exact=1' : reach === 'known' ? '&known=1' : '';
  return `domain=${encodeURIComponent(domain)}${flag}`;
}

/** What a "no logo" answer is remembered under. Without a lookup of the domain itself it says nothing about that. */
export function failedBrandKey(domain: string, reach: BrandReach): string {
  return reach === 'domain' || reach === 'exact' ? domain : `org:${domain}`;
}
