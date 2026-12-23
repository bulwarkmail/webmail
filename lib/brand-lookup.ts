import { getRootDomain, isBelowUnlistedSuffix } from '@/lib/root-domain';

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

/**
 * Whether a From domain may be below an organisational domain. The browser goes
 * by the short list of suffixes, so it also says so of a domain that is one
 * itself; the server knows better and answers for it. It never takes a domain
 * for an organisational one that the server doesn't: that one's own logo would
 * never be asked for.
 */
export function belowOrganisation(domain: string): boolean {
  const root = getRootDomain(domain);
  return root !== domain || isBelowUnlistedSuffix(root);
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

/**
 * What a logo that didn't come is remembered under: each question has its own,
 * and only an answer about the domain itself counts for the others too.
 */
export function failedBrandKey(domain: string, reach: BrandReach): string {
  if (reach === 'domain' || reach === 'exact') return domain;
  return reach === 'known' ? `known:${domain}` : `org:${domain}`;
}
