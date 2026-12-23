"use client";

import { useSyncExternalStore } from "react";
import { belowOrganisation, brandReach, type BrandReach } from "@/lib/brand-lookup";
import { brandLogosSeen } from "@/stores/favicon-refresh-store";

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
