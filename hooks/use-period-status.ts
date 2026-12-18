"use client";

import { useEffect, useState } from "react";
import { isPeriodBoundary, periodStatus, type PeriodStatus } from "@/lib/sieve/period";

// A timer runs late after the computer slept: while a boundary lies ahead,
// the status is looked at again at least this often.
const RECHECK_MS = 60_000;

/** Milliseconds until where now falls in the period changes; null once it no longer does. */
function untilNextChange(from: string | undefined, until: string | undefined, now: number): number | null {
  const changes = [
    isPeriodBoundary(from) ? Date.parse(from) : Number.NaN,
    // Expired only past the last moment, which periodStatus counts in, as the Sieve test does.
    isPeriodBoundary(until) ? Date.parse(until) + 1 : Number.NaN,
  ].filter((at) => at > now);
  return changes.length > 0 ? Math.min(...changes) - now : null;
}

/**
 * Where now falls in the period from `from` to `until` (see periodStatus; null
 * without a period, an empty boundary counting as none), kept current: the
 * component renders again as now passes a boundary.
 */
export function usePeriodStatus(from: string | null | undefined, until: string | null | undefined): PeriodStatus | null {
  const activeFrom = from || undefined;
  const activeUntil = until || undefined;
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const wait = untilNextChange(activeFrom, activeUntil, Date.now());
    if (wait === null) return;
    const timer = setTimeout(() => setTick((n) => n + 1), Math.min(wait, RECHECK_MS));
    return () => clearTimeout(timer);
  }, [activeFrom, activeUntil, tick]);
  return periodStatus({ activeFrom, activeUntil });
}
