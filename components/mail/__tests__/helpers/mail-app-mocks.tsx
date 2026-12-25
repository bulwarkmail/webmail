/**
 * What the mail page needs around it, for `vi.mock`:
 *
 *   vi.mock('next/dynamic', async () => (await import('./helpers/mail-app-mocks')).lazyDynamic());
 *
 * Import nothing here from a store or the page: the factory would wait for itself.
 */
import React, { Suspense, lazy } from 'react';

/** next/dynamic: loads the component on its first render and shows nothing until then. */
export const lazyDynamic = () => ({
  default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
    const Component = lazy(async () => ({ default: await load() }));
    return function Dynamic(props: Record<string, unknown>) {
      return <Suspense fallback={null}><Component {...props} /></Suspense>;
    };
  },
});

/** @/hooks/use-media-query: a desktop, neither phone nor tablet. */
export const desktopScreen = () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
  useIsDesktop: () => true,
});
