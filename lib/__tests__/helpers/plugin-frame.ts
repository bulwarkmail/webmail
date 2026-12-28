import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import { markTestHostMessage } from './host-message';

/** The host posts from this document's own origin. */
export const HOST_ORIGIN = window.location.origin;

/** The window that frames the runtime under test, a new one for each test. */
export let hostWindow: { postMessage: ReturnType<typeof vi.fn> };

/** Makes each test's document a plugin frame inside `hostWindow`, with a runtime that hasn't started. */
export function framedByHost(): void {
  const realParent = Object.getOwnPropertyDescriptor(window, 'parent')!;
  beforeEach(() => {
    // The runtime keeps its host binding and boot flag at module scope.
    vi.resetModules();
    hostWindow = { postMessage: vi.fn() };
    Object.defineProperty(window, 'parent', { configurable: true, get: () => hostWindow as unknown as Window });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    Object.defineProperty(window, 'parent', realParent);
  });
}

export async function mountRuntime(): Promise<void> {
  const { SandboxRuntime } = await import('@/lib/plugin-sandbox/runtime');
  render(React.createElement(SandboxRuntime));
}

/** A message from the host, the way the browser delivers it. */
export function post(data: unknown): void {
  const ev = new MessageEvent('message', { data, origin: HOST_ORIGIN });
  // jsdom only accepts real Window objects in the constructor's `source`.
  Object.defineProperty(ev, 'source', { value: hostWindow });
  window.dispatchEvent(markTestHostMessage(ev));
}
