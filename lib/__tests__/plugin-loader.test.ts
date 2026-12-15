import { describe, it, expect, beforeEach } from 'vitest';
import {
  deactivatePlugin,
} from '../plugin-loader';
import { clearAllHooks } from '../plugin-hooks';
import { pluginErrorTracker } from '../plugin-hook-bus';

beforeEach(() => {
  clearAllHooks();
  pluginErrorTracker.resetAll();
});

describe('deactivatePlugin', () => {
  it('does nothing for unknown plugin (no error)', () => {
    expect(() => deactivatePlugin('nonexistent')).not.toThrow();
  });
});
