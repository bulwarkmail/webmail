import { describe, it, expect, beforeEach } from 'vitest';
import {
  deactivatePlugin,
  isPluginActive,
  deactivateAllPlugins,
} from '../plugin-loader';
import { clearAllHooks } from '../plugin-hooks';
import { pluginErrorTracker } from '../plugin-hook-bus';

beforeEach(() => {
  clearAllHooks();
  pluginErrorTracker.resetAll();
});

describe('isPluginActive', () => {
  it('returns false for unknown plugin', () => {
    expect(isPluginActive('nonexistent')).toBe(false);
  });
});

describe('deactivatePlugin', () => {
  it('does nothing for unknown plugin (no error)', () => {
    expect(() => deactivatePlugin('nonexistent')).not.toThrow();
  });
});

describe('deactivateAllPlugins', () => {
  it('does not throw when no plugins active', () => {
    expect(() => deactivateAllPlugins()).not.toThrow();
  });
});
