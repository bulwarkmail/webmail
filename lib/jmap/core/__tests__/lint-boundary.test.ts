/**
 * The lint rule that keeps lib/jmap/core free of the app and the browser,
 * run on probe code at a core path: every way out must be an error.
 */
import { describe, expect, it } from 'vitest';
import { ESLint } from 'eslint';

const eslint = new ESLint({ cwd: process.cwd() });

async function problems(code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: 'lib/jmap/core/lint-probe.ts' });
  return result.messages.filter((m) => m.severity === 2).map((m) => m.ruleId ?? m.message);
}

describe('the core lint boundary', () => {
  it.each([
    ['an app import', "import { x } from '@/stores/auth-store';\nexport const y = x;"],
    ['a parent import', "import { x } from '../client';\nexport const y = x;"],
    ['React', "import { useState } from 'react';\nexport const y = useState;"],
    ['a dynamic app import', "export const y = () => import('@/lib/debug');"],
    ['a dynamic import of a variable path', "export const y = (p: string) => import(p);"],
    ['a dynamic import of a template', "const name = 'debug';\nexport const y = () => import(`@/lib/${name}`);"],
    ['require', "export const y = require('@/lib/debug');"],
    ['a type of another module', "export type Y = import('@/lib/debug').Debug;"],
    ['window', 'export const y = () => window.location;'],
    ['console', "export const y = () => console.log('x');"],
    ['globalThis.process', 'export const y = () => globalThis.process;'],
    ['an alias of globalThis', 'const g = globalThis;\nexport const y = () => (g as unknown as { process: unknown }).process;'],
    ['a cast of globalThis', 'export const y = () => (globalThis as unknown as { window: unknown }).window;'],
    ['Reflect on globalThis', "export const y = () => Reflect.get(globalThis, 'console');"],
    ['self', 'export const y = () => self.localStorage;'],
  ])('refuses %s', async (_what, code) => {
    expect(await problems(code)).not.toEqual([]);
  });

  it('lets core code through', async () => {
    expect(await problems("import { answerAt } from './calls';\nexport const y = answerAt;\nexport const z = () => setTimeout(() => {}, 1);")).toEqual([]);
  });
});
