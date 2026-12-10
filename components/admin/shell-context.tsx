'use client';

import { createContext, useContext } from 'react';
import type { AdminAttention } from './admin-status';

export interface AdminShellContextValue {
  /** Where a page's save bar renders: below the scrolling content, above the mobile rail. */
  saveBarHost: HTMLElement | null;
  /** Re-reads the states shown next to sidebar entries and what needs the admin. */
  refreshBadges: () => void;
  /** What needs the admin, which the page it belongs to shows under its title. */
  attention?: AdminAttention[];
}

export const AdminShellContext = createContext<AdminShellContextValue | null>(null);

export function useAdminShell(): AdminShellContextValue | null {
  return useContext(AdminShellContext);
}
