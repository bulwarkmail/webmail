import { useSyncExternalStore } from 'react';

let fileSupportProbe: boolean | null = null;
const listeners = new Set<() => void>();

export function setFileSupportProbe(value: boolean | null): void {
  if (fileSupportProbe === value) return;
  fileSupportProbe = value;
  for (const listener of listeners) listener();
}

export function getFileSupportProbe(): boolean | null {
  return fileSupportProbe;
}

export function useFileSupportProbe(): boolean | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getFileSupportProbe,
    getFileSupportProbe,
  );
}
