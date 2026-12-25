import { useEffect, useState } from "react";
import { displayNow } from "@/lib/timezone";

/** The time on the clock of the user's zone, read again every minute while `ticking`. */
export function useNow(ticking = true): Date {
  const [now, setNow] = useState(displayNow);
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setNow(displayNow()), 60_000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}
