/** Posts to the service worker of this page once it is ready. Without one, or when it fails, nothing happens. */
export function postToServiceWorker(message: { type: string } & Record<string, unknown>): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  void navigator.serviceWorker.ready
    .then((registration) => (navigator.serviceWorker.controller ?? registration.active)?.postMessage(message))
    .catch(() => {});
}
