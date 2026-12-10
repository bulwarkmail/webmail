"use client";

import { useTranslations } from "next-intl";
import { PenSquare } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type FloatingComposeKind = "mv-phone" | "pane";

/**
 * Whether the mail page shows the floating button: in a Pro pane, which has
 * no rail of its own, and on a Mountain View phone. Everywhere else Compose
 * heads the app rail (the tab bar on a phone), and Mountain View's desktop
 * has it in its folder column. Not while a message is being written: it sat
 * over the list next to the open composer, offering a second one.
 */
export function floatingComposeShown(o: {
  mvShell: boolean; mvMobile: boolean; composerOpen: boolean; isEmbedded: boolean;
}): boolean {
  if (o.mvShell || o.composerOpen) return false;
  return o.isEmbedded || o.mvMobile;
}

/** Compose over the bottom end corner of the message list. */
export function FloatingComposeButton({ kind, onCompose }: { kind: FloatingComposeKind; onCompose: () => void }) {
  const t = useTranslations();
  return (
    <Button
      onClick={onCompose}
      className={cn(
        // Under the drawer's backdrop (z-40), which comes earlier in the page.
        "absolute z-30 shadow-lg bottom-4 end-4",
        kind === "mv-phone" && "h-14 gap-3 rounded-2xl px-5",
        kind === "pane" && "h-12 w-12 rounded-full",
      )}
      aria-label={t("sidebar.compose")}
      title={t("sidebar.compose_hint")}
      data-tour="compose-button"
      data-floating-compose={kind}
    >
      <PenSquare className={kind === "mv-phone" ? "h-6 w-6" : "h-5 w-5"} />
      {kind === "mv-phone" && <span className="text-sm font-medium">{t("sidebar.compose")}</span>}
    </Button>
  );
}
