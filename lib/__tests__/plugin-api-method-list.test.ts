import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { API_AREAS, API_METHODS } from '../plugin-sandbox/host-api';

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
});
