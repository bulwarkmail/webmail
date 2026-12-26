// The Lite build deletes app/(main)/admin (scripts/lite/lib.mjs) and never
// loads this module, but the type check still wants to know what it holds.
// No import at the top: with one this would add to the module, not declare it.
declare module '@/app/(main)/admin/_tab' {
  import type { ComponentType } from 'react';
  export const AdminTab: ComponentType<{ tabId: string }>;
}
