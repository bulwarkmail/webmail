"use client";

import { useSyncExternalStore } from 'react';
import { allPages, subscribePages, type RegisteredPage } from '@/lib/plugin-sandbox/pages';

/** Pages plugins registered with api.ui.setPages, in install order. */
export function usePluginPages(): RegisteredPage[] {
  return useSyncExternalStore(subscribePages, allPages, allPages);
}

/** The in-app route of a plugin page: /apps/<pluginId>/<pageId>. */
export function pluginPageHref(page: Pick<RegisteredPage, 'pluginId' | 'id'>): string {
  return `/apps/${encodeURIComponent(page.pluginId)}/${encodeURIComponent(page.id)}`;
}

/** The page an address of that route names, and the path below it. Null for any other address. */
export function pluginPageOf(pathname: string): { pluginId: string; pageId: string; path: string } | null {
  const [head, pluginId, pageId, ...rest] = pathname.split(/[?#]/)[0].split('/').filter(Boolean).map((part) => {
    try { return decodeURIComponent(part); } catch { return part; }
  });
  return head === 'apps' && pluginId && pageId ? { pluginId, pageId, path: rest.join('/') } : null;
}

/** Whether `pathname` (locale already stripped) shows this page. */
export function isPluginPageActive(pathname: string, page: Pick<RegisteredPage, 'pluginId' | 'id'>): boolean {
  const href = pluginPageHref(page);
  return pathname === href || pathname.startsWith(`${href}/`);
}
