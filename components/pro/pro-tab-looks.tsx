"use client";

import { useTranslations } from "next-intl";
import {
  Calendar, FileText, Folder, ListCheck, Mail, MailOpen, PenSquare, Puzzle, Search, Settings, Shield, Users, type AppIcon,
} from "@/components/icons";
import { NamedIcon } from "@/components/icons/use-named-icon";
import { SidebarAppIcon } from "@/components/layout/sidebar-app-icon";
import { usePluginPages } from "@/hooks/use-plugin-pages";
import { useResolvedSidebarApps } from "@/hooks/use-resolved-sidebar-apps";
import type { ProTab, ProTabKind } from "@/stores/pro-tab-store";

const TAB_ICONS: Record<ProTabKind, AppIcon> = {
  mail: Mail,
  calendar: Calendar,
  tasks: ListCheck,
  contacts: Users,
  files: Folder,
  settings: Settings,
  admin: Shield,
  compose: PenSquare,
  email: MailOpen,
  folder: Folder,
  search: Search,
  "sidebar-app": Puzzle,
  "plugin-page": Puzzle,
  document: FileText,
};

type NamedTab = Pick<ProTab, "title" | "labelKey" | "appData" | "pageData">;

/** What a tab is called. An app and a plugin's page as the rail names them now, whatever they were called when they opened. */
export function useTabName(): (tab: NamedTab) => string {
  const tSidebar = useTranslations("sidebar");
  const apps = useResolvedSidebarApps();
  const pages = usePluginPages();
  return (tab) => {
    const live = tab.appData
      ? apps.find((app) => app.id === tab.appData!.appId)?.name
      : tab.pageData && pages.find((page) => page.pluginId === tab.pageData!.pluginId && page.id === tab.pageData!.pageId)?.title;
    return live ?? tab.title ?? tSidebar(tab.labelKey);
  };
}

/** A tab's icon: an app's and a plugin page's own, as on the rail. */
export function ProTabIcon({ tab, className }: { tab: Pick<ProTab, "kind" | "appData" | "pageData">; className?: string }) {
  if (tab.appData) return <SidebarAppTabIcon appId={tab.appData.appId} className={className} />;
  if (tab.pageData) return <PluginPageTabIcon {...tab.pageData} className={className} />;
  const Icon = TAB_ICONS[tab.kind];
  return <Icon className={className} />;
}

function SidebarAppTabIcon({ appId, className }: { appId: string; className?: string }) {
  const app = useResolvedSidebarApps().find((candidate) => candidate.id === appId);
  return app ? <SidebarAppIcon app={app} className={className} /> : <Puzzle className={className} />;
}

function PluginPageTabIcon({ pluginId, pageId, className }: { pluginId: string; pageId: string; className?: string }) {
  const page = usePluginPages().find((candidate) => candidate.pluginId === pluginId && candidate.id === pageId);
  return <NamedIcon name={page?.icon} fallback={Puzzle} className={className} />;
}
