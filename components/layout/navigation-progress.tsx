"use client";

import { useEffect, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  finishNavigationProgress,
  isNavigationProgressShown,
  subscribeNavigationProgress,
} from "@/lib/navigation-progress";

/**
 * A thin bar along the top of the window while a page loads, such as Settings
 * after a click in the rail (#2196). lib/navigation-progress.ts decides when
 * it shows; this draws it and ends it once the new page has drawn, which is
 * when the pathname changes. It never takes a click or the focus.
 */
export function NavigationProgress() {
  const pathname = usePathname();
  const shown = useSyncExternalStore(subscribeNavigationProgress, isNavigationProgressShown, () => false);
  const t = useTranslations("common");

  useEffect(() => {
    finishNavigationProgress();
  }, [pathname]);

  if (!shown) return null;
  // Above the desktop window menu bar (z-[100002]), which also sits at the top edge.
  return (
    <div
      role="progressbar"
      aria-label={t("loading")}
      className="pointer-events-none fixed top-0 start-0 end-0 z-[100003] h-0.5 overflow-hidden"
    >
      <div className="navigation-progress-segment absolute inset-y-0 bg-primary" />
    </div>
  );
}
