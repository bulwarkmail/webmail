import { useEffect } from 'react';
import { useIsTabInFront } from '@/hooks/use-pane-context';
import { useUIStore } from '@/stores/ui-store';

/**
 * Says that a form or a preview has its buttons where the corner cards (PWA install,
 * push) would lie. They wait until it is closed. A composer or a started quick reply
 * says so through useComposingSurface.
 */
export function useCornerInUse(active = true): void {
  const inFront = useIsTabInFront();
  const using = active && inFront;
  useEffect(() => {
    if (!using) return;
    const count = (by: number) => useUIStore.setState((state) => ({ cornerInUseCount: Math.max(0, state.cornerInUseCount + by) }));
    count(1);
    return () => count(-1);
  }, [using]);
}

/** Whether the corner cards have to wait. */
export const useCornerCardsWait = () => useUIStore((state) => state.composingCount > 0 || state.cornerInUseCount > 0);
