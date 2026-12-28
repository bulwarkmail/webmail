"use client";

import { useEffect } from "react";
import { takeTabsIntro } from "@/lib/tabs-intro";
import { useTour } from "./tour-provider";

/** While the tab strip shows: once after tabs were turned on, the tour points at it. */
export function TabsIntro() {
  const { showTabsStep } = useTour();
  useEffect(() => {
    const timer = window.setTimeout(() => { if (takeTabsIntro()) showTabsStep(); }, 600);
    return () => window.clearTimeout(timer);
  }, [showTabsStep]);
  return null;
}
