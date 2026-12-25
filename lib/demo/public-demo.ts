/**
 * The project's own demo, told apart from an instance someone runs with
 * demo data (DEMO_MODE): that one is installed already, so the way to an
 * installation is only offered on the public one, by its host name.
 */

export const DEMO_INSTALL_URL = 'https://bulwarkmail.org/download?utm_source=demo';

export function isPublicDemoHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === 'demo.bulwarkmail.org' || host.endsWith('.demo.bulwarkmail.org');
}

/** Where the install link goes in this browser tab, or null outside the public demo. */
export function demoInstallUrl(): string | null {
  return typeof window !== 'undefined' && isPublicDemoHost(window.location.hostname) ? DEMO_INSTALL_URL : null;
}
