'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import type { AdminPageGroup, AdminPageId } from '@/lib/admin/admin-nav';

/**
 * The names in the admin navigation, in the user's language (admin.nav in
 * the catalog). The sidebar, its search and the page headings all read them
 * here, so a section is called the same in the sidebar and on its page.
 */
export interface AdminNavText {
  page: (id: AdminPageId) => string;
  /** The line under the page title. */
  description: (id: AdminPageId) => string;
  section: (page: AdminPageId, id: string) => string;
  /** The sidebar heading of a group; null for `top`, which has none. */
  group: (group: AdminPageGroup) => string | null;
}

export function useAdminNavText(): AdminNavText {
  const t = useTranslations('admin.nav');
  return useMemo(() => ({
    page: (id) => t(`labels.${id}`),
    description: (id) => t(`descriptions.${id}`),
    section: (page, id) => t(`sections.${page}.${id}`),
    group: (group) => (group === 'top' ? null : t(`groups.${group}`)),
  }), [t]);
}

/** The title and description for an admin page's header. */
export function useAdminPageHeader(id: AdminPageId): { title: string; description: string } {
  const nav = useAdminNavText();
  return { title: nav.page(id), description: nav.description(id) };
}
