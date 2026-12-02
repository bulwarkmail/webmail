"use client";

import { useTranslations } from "next-intl";
import { useConfig } from "@/hooks/use-config";

export interface WebAppCodeDisplayProps {
  code: string;
}

export function WebAppCodeDisplay({ code }: WebAppCodeDisplayProps) {
  const t = useTranslations("login.web_app");
  const { appName } = useConfig();
  return (
    <div className="w-full max-w-sm mx-auto px-4 text-center space-y-6" data-testid="web-app-code-display">
      <h1 className="text-xl font-medium text-foreground">{t("display_title", { app: appName })}</h1>
      <p
        className="font-mono text-4xl font-semibold tracking-[0.3em] text-foreground select-all"
        aria-label={code.split("").join(" ")}
        data-testid="web-app-code"
      >
        {code}
      </p>
      {/* Anyone can start this sign-in and send the provider's link to someone
          else, whose screen then shows the code: only the code keeps them out. */}
      <p className="text-sm text-muted-foreground" data-testid="web-app-code-warning">
        {t("display_warning", { app: appName })}
      </p>
    </div>
  );
}
