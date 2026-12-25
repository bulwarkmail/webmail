import { vi } from 'vitest';

/**
 * Stand-ins for what the whole Contacts page asks of the app around it, for `vi.mock`:
 *
 *   vi.mock('next/navigation', async () => (await import('./helpers/page-mocks')).contactsRoute());
 */

/** next/navigation on /en/contacts, without search params. */
export const contactsRoute = () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
  useParams: () => ({ locale: 'en' }),
  usePathname: () => '/en/contacts',
  useSearchParams: () => new URLSearchParams(),
});

/** hooks/use-sidebar-apps with no app open. */
export const noSidebarApps = () => ({
  useSidebarApps: () => ({
    showAppsModal: false, inlineApp: null, handleManageApps: vi.fn(),
    handleInlineApp: vi.fn(), closeInlineApp: vi.fn(), closeAppsModal: vi.fn(),
  }),
});
