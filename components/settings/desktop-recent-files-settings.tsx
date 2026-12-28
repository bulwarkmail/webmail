"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { getDesktopBridge } from "@/lib/desktop/bridge";
import { recentFilesAccessStored, revokeRecentFilesAccess } from "@/lib/desktop/recent-files";
import { toast } from "@/stores/toast-store";
import { SettingsSection, SettingItem } from "./settings-section";

/**
 * In the desktop app: the user's yes to seeing the files they opened recently, stored in the
 * shell, and the way to take it back. Nothing shows in a browser, in an older shell, before a
 * yes, or when an organisation's policy set it.
 */
export function DesktopRecentFilesSettings() {
  const t = useTranslations("desktop_recent_files");
  const tError = useTranslations("uxs2_ident.addresses");
  const [stored, setStored] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void recentFilesAccessStored().then((yes) => { if (live) setStored(yes); });
    return () => { live = false; };
  }, []);

  if (!stored) return null;

  // Standalone, the app is its own server.
  const standalone = getDesktopBridge()?.mode === "standalone";

  const revoke = async () => {
    setBusy(true);
    try {
      await revokeRecentFilesAccess();
      setStored(false);
      toast.success(t("revoked"));
    } catch {
      toast.error(tError("save_failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSection id="desktop-recent-files" title={t("title")} description={t(standalone ? "description_app" : "description")}>
      <SettingItem label={t(standalone ? "label_app" : "label")} description={t("label_description")}>
        <Button variant="outline" disabled={busy} onClick={() => void revoke()}>{t("revoke")}</Button>
      </SettingItem>
    </SettingsSection>
  );
}
