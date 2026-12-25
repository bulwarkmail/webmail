/**
 * Resolves true once `test` holds (at once if it does), or false after `ms`.
 * It is asked again whenever `subscribe` calls back.
 */
export function waitUntil(subscribe: (listener: () => void) => () => void, test: () => boolean, ms: number): Promise<boolean> {
  if (test()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (met: boolean) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(met);
    };
    const timer = setTimeout(() => finish(false), ms);
    const unsubscribe = subscribe(() => { if (test()) finish(true); });
  });
}
