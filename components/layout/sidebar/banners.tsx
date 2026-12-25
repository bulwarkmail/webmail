"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import {
  Download,
  RotateCcw,
  FlaskConical,
  Play,
  Loader2,
} from "@/components/icons";
import { cn } from "@/lib/cn";
import { IconButton } from "@/components/ui/icon-button";
import { useShallow } from "zustand/react/shallow";
import { useAuthStore } from "@/stores/auth-store";
import { useTour } from "@/components/tour/tour-provider";
import { demoInstallUrl } from "@/lib/demo/public-demo";

export function DemoBanner({ ruled }: { ruled: boolean }) {
  const t = useTranslations('sidebar');
  const tDemoWelcome = useTranslations('demo_welcome');
  const { isDemoMode, loginDemo } = useAuthStore(useShallow((state) => ({ isDemoMode: state.isDemoMode, loginDemo: state.loginDemo })));
  const { startTour, resetTourCompletion } = useTour();
  const router = useRouter();
  const [isResetting, setIsResetting] = useState(false);

  if (!isDemoMode) return null;

  const handleReset = async () => {
    setIsResetting(true);
    router.push('/');
    // Also put the seeded demo preferences (tags, merged inbox, templates) back.
    try { localStorage.removeItem('bulwark-demo-seed'); } catch { /* storage blocked */ }
    await loginDemo();
    setIsResetting(false);
  };

  const handleStartTour = () => {
    resetTourCompletion();
    router.push('/');
    setTimeout(() => startTour(), 100);
  };

  // One line in the sidebar's own style, like a section header: muted label,
  // the header's small icon buttons, no tinted block. Icon-only because
  // "Tour" and "Reset" run long in several locales and the line is narrow.
  const buttonClass = "-my-0.5 h-6 w-6 rounded text-muted-foreground/70 hover:bg-pane-hover hover:text-foreground";
  const installUrl = demoInstallUrl();
  return (
    <div className={cn("w-full text-sm text-muted-foreground", ruled && "border-b border-border")}>
      <div data-tour="demo-banner" className="flex items-center gap-2 w-full px-3 py-2">
        <FlaskConical className="w-4 h-4 flex-shrink-0" />
        <span className="flex-1 truncate">{t("demo_banner")}</span>
        <IconButton label={t("demo_tour")} onClick={handleStartTour} className={buttonClass}>
          <Play className="w-3.5 h-3.5" />
        </IconButton>
        <IconButton label={t("demo_reset")} onClick={handleReset} disabled={isResetting} className={buttonClass}>
          {isResetting ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <RotateCcw className="w-3.5 h-3.5" />
          )}
        </IconButton>
      </div>
      {/* A phone has no reading pane with the welcome, so its install link is here. */}
      {installUrl && (
        <a
          href={installUrl}
          target="_blank"
          rel="noopener"
          className="flex min-h-11 items-center gap-2 px-3 pb-1 font-medium text-foreground hover:underline md:hidden"
        >
          <Download className="w-4 h-4 flex-shrink-0 text-muted-foreground" />
          {tDemoWelcome('install')}
        </a>
      )}
    </div>
  );
}
