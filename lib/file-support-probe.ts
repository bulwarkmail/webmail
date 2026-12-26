import { useSyncExternalStore } from 'react';
import { createListeners } from './listeners';

let fileSupportProbe: boolean | null = null;
const listeners = createListeners();

export function setFileSupportProbe(value: boolean | null): void {
  if (fileSupportProbe === value) return;
  fileSupportProbe = value;
  listeners.notify();
}

export function getFileSupportProbe(): boolean | null {
  return fileSupportProbe;
}

export function useFileSupportProbe(): boolean | null {
  return useSyncExternalStore(listeners.subscribe, getFileSupportProbe, getFileSupportProbe);
}
