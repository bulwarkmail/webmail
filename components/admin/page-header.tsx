'use client';

import type { ReactNode } from 'react';
import { AlertTriangle, ArrowLeft } from '@/components/icons';
import { useAdminLocation } from '@/hooks/use-admin-navigation';
import { useIsDesktop } from '@/hooks/use-media-query';
import { cn } from '@/lib/cn';
import { AdminLink } from './admin-link';
import { useAdminShell } from './shell-context';

interface AdminPageHeaderProps {
  title: ReactNode;
  /** A detail page's line under its title. */
  description?: ReactNode;
  /** Buttons on the end side of the header. */
  actions?: ReactNode;
  /** A link back to the parent page, for detail pages. */
  back?: { href: string; label: string };
  /** Something between the back link and the title, such as an icon. */
  leading?: ReactNode;
}

/**
 * The header of an admin page. The page list says which page is open (on a
 * phone the bar above does), so a page of the list has its name for screen
 * readers only, as in Settings, and shows its actions. A detail page has the
 * way back and its title. Below it, what on this page needs the admin (the
 * sidebar marks the entry), so /admin can open here and say why.
 */
export function AdminPageHeader({ title, description, actions, back, leading }: AdminPageHeaderProps) {
  const location = useAdminLocation();
  const isDesktop = useIsDesktop();
  const attention = useAdminShell()?.attention ?? [];
  const notices = back || location.detail ? [] : attention.filter((a) => a.page === location.page);
  return (
    <div className={cn('space-y-3', (back || actions || notices.length > 0) && 'mb-6')}>
      {/* The phone's top bar has the back arrow and the page's name. */}
      {back && isDesktop && (
        <AdminLink
          href={back.href}
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
        >
          <ArrowLeft className="w-4 h-4 rtl:rotate-180" />
          {back.label}
        </AdminLink>
      )}
      {!back && isDesktop && <h1 className="sr-only">{title}</h1>}
      {(back || actions) && (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          {back && (
            <div className="flex items-start gap-3 min-w-0">
              {leading}
              <div className="min-w-0">
                <h1 className="text-xl font-semibold text-foreground leading-tight">{title}</h1>
                {description && <p className="text-sm text-muted-foreground mt-1">{description}</p>}
              </div>
            </div>
          )}
          {actions && <div className="flex flex-wrap items-center gap-2 shrink-0 sm:ms-auto">{actions}</div>}
        </div>
      )}
      {notices.length > 0 && (
        <div role="status" className="pt-1">
          {notices.map((notice) => (
            <div key={notice.body} data-testid="admin-attention" className="flex items-start gap-2.5 border-b border-border py-3">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
              <div className="min-w-0">
                {notice.title && <p className="text-sm font-medium text-foreground">{notice.title}</p>}
                <p className={cn('text-sm', notice.title ? 'mt-0.5 text-muted-foreground' : 'text-foreground')}>{notice.body}</p>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
