import { IS_LITE, LITE_BUILD_ID } from '@/lib/lite';

/**
 * Which build answered a request (#523). Every response of the server
 * carries X-Bulwark-Build (next.config.ts); when it isn't this tab's build,
 * a deploy happened (an update swapped the container, a rollout moved on)
 * and the tab is told with NEW_BUILD_EVENT. components/app-update-prompt.tsx
 * then asks /api/version and offers a reload; nothing reloads by itself.
 */

export const BUILD_HEADER = 'X-Bulwark-Build';
export const NEW_BUILD_EVENT = 'bulwark:new-build';

/** The build this tab runs; empty where there is none (tests). */
export function currentBuildId(): string {
  return (IS_LITE ? LITE_BUILD_ID : process.env.NEXT_PUBLIC_BUILD_ID) ?? '';
}

/** Whether a response's build header names another build than this tab's. */
export function isOtherBuild(served: string | null | undefined, current = currentBuildId()): boolean {
  return !!served && !!current && served.trim() !== '' && served !== current;
}

/** Looks at a response of this app's server; never throws. */
export function noteServedBuild(response: Response | null | undefined): void {
  if (typeof window === 'undefined') return;
  let served: string | null | undefined;
  try {
    served = response?.headers?.get?.(BUILD_HEADER);
  } catch {
    return;
  }
  if (!isOtherBuild(served)) return;
  window.dispatchEvent(new CustomEvent<string>(NEW_BUILD_EVENT, { detail: served! }));
}
