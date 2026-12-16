import { describe, it, expect } from 'vitest';
import { checkPluginManifest } from '../extension-package';
import { fieldProblem } from '../plugin-setting-fields';

// A plugin's settings pattern ran on the native backtracking engine: on the
// server when the manifest check tested a field's defaults, and on every
// keystroke in the settings form. `(a+)+` against thirty characters took
// seconds, against forty hours, and the server stopped answering anyone.
// Patterns now run in linear time (lib/plugin-pattern.ts).

describe('a settings pattern from a plugin', () => {
  const manifest = (pattern: string, entry: string) => ({
    id: 'redos-probe', name: 'Probe', version: '1.0.0', author: 'x', type: 'hook', permissions: [],
    settingsSchema: { hosts: { type: 'list', label: 'Hosts', pattern, default: [entry] } },
  });

  it('checks a default on the server without backtracking', () => {
    const start = performance.now();
    const check = checkPluginManifest(manifest('(a+)+', 'a'.repeat(30) + '!'));
    expect(performance.now() - start).toBeLessThan(1000);
    expect(check.errors.join(' ')).toContain('which the field itself would refuse');
  });

  it('refuses a pattern with a backreference at install', () => {
    const check = checkPluginManifest(manifest('(a)\\1', 'aa'));
    expect(check.errors.join(' ')).toMatch(/pattern is not a valid regular expression, or uses a backreference/);
  });

  it('checks what the user types without backtracking', () => {
    const start = performance.now();
    const problem = fieldProblem({ type: 'string', label: 'S', pattern: '(a+)+' }, 'a'.repeat(30) + '!');
    expect(performance.now() - start).toBeLessThan(1000);
    expect(problem).toEqual({ code: 'pattern' });
  });
});
