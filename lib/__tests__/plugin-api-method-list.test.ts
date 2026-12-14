import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { API_AREAS, API_METHODS, dispatchApiCall } from '../plugin-sandbox/host-api';
import type { InstalledPlugin } from '../plugin-types';

const SANDBOX = path.resolve(__dirname, '../plugin-sandbox');

/**
 * The sandbox side of the API: runtime.tsx and the assistant areas'
 * runtime files call the host by method name. The sandbox bundle can't
 * import the host's list, so it is checked against it here.
 */
function sandboxMethodNames(): string[] {
  const files = [
    path.join(SANDBOX, 'runtime.tsx'),
    ...readdirSync(path.join(SANDBOX, 'assistant'))
      .filter((name) => name.endsWith('.runtime.ts'))
      .map((name) => path.join(SANDBOX, 'assistant', name)),
  ];
  const names = new Set<string>();
  for (const file of files) {
    for (const m of readFileSync(file, 'utf8').matchAll(/callApi\(\s*['"`]([a-zA-Z]+\.[a-zA-Z]+)['"`]/g)) names.add(m[1]);
  }
  return [...names].sort();
}

describe('the plugin API method list', () => {
  it('has each method in one area only', () => {
    const seen = new Map<string, number>();
    for (const area of API_AREAS) for (const method of Object.keys(area)) seen.set(method, (seen.get(method) ?? 0) + 1);
    expect([...seen].filter(([, count]) => count > 1).map(([method]) => method)).toEqual([]);
  });

  it('is what the sandbox runtime calls, no more and no less', () => {
    expect(sandboxMethodNames()).toEqual(Object.keys(API_METHODS).sort());
  });

  // The name arrives in a message from the plugin's frame, so it can be
  // anything: an array with one name in it reads as that name in a lookup.
  it.each([
    [['storage.keys']],
    [{ toString: () => 'storage.keys' }],
    [42],
    [null],
    [undefined],
  ])('refuses a method name that is not a string (%j)', async (name) => {
    const plugin = {
      id: 'probe', name: 'probe', version: '1.0.0', author: 'test', description: '', type: 'ui-extension',
      permissions: [], grantedPermissions: [], entrypoint: 'index.js', enabled: true, status: 'running', settings: {},
    } as unknown as InstalledPlugin;
    expect(Object.keys(API_METHODS)).toContain('storage.keys');
    await expect(dispatchApiCall(plugin, name as unknown as string, [])).rejects.toThrow(/Unknown API method/);
  });
});
