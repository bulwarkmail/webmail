import { useEffect } from 'react';
import { create } from 'zustand';

/** What a composer does right now, for the status bar. Lists and calendars say it in their own stores. */
export type Activity = 'sending' | 'saving';

export const useActivityStore = create<Record<Activity, number>>(() => ({ sending: 0, saving: 0 }));

/** Counts this component in while `active`. */
export function useActivity(kind: Activity, active: boolean): void {
  useEffect(() => {
    if (!active) return;
    useActivityStore.setState((s) => ({ [kind]: s[kind] + 1 }));
    return () => useActivityStore.setState((s) => ({ [kind]: s[kind] - 1 }));
  }, [kind, active]);
}
