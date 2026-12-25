/**
 * Stand-in for hooks/use-media-query, for `vi.mock`:
 *
 *   vi.mock('@/hooks/use-media-query', async () => (await import('./helpers/media-query')).screenSize());
 *
 * A full desktop, or what `media` says at each render: `desktop` is the full desktop, and with
 * neither it is a tablet, where the sidebar opens over the page.
 */
export const screenSize = (media = { mobile: false, desktop: true }) => ({
  useIsMobile: () => media.mobile,
  useIsDesktop: () => !media.mobile,
  useIsFullDesktop: () => media.desktop,
  useIsTablet: () => !media.mobile && !media.desktop,
  useMediaQuery: () => false,
});
