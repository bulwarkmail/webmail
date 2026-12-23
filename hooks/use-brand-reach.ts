"use client";

import { useSyncExternalStore } from "react";
import { belowOrganisation, brandReach, failedBrandKey, type BrandReach } from "@/lib/brand-lookup";
import { brandLogosSeen, failedBrandDomains } from "@/stores/favicon-refresh-store";

const NOTHING = () => () => {};

/** How the logo of a message's From domain may be asked for; `mayLoad`: the message's remote content may load. */
export function useBrandReach(domain: string | undefined, mayLoad: boolean): BrandReach {
  const below = domain !== undefined && belowOrganisation(domain);
  const seen = useSyncExternalStore(
    below ? brandLogosSeen.subscribe : NOTHING,
    () => below && brandLogosSeen.has(domain),
    () => false,
  );
  return domain === undefined ? 'organisation' : brandReach(domain, mayLoad, seen);
}

/** Whether the server said there is no logo: for the domain itself, or to the question `reach` stands for. */
export function useBrandLogoMissing(domain: string | undefined, reach: BrandReach): boolean {
  return useSyncExternalStore(
    domain === undefined ? NOTHING : failedBrandDomains.subscribe,
    () => domain !== undefined && (failedBrandDomains.none(domain) || failedBrandDomains.none(failedBrandKey(domain, reach))),
    () => false,
  );
}
