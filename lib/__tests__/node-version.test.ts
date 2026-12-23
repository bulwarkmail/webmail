// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { isUnsafeNode, unsafeNodeVersion } from '../node-version';

describe('unsafe Node.js versions', () => {
  it.each(['26.0.0', 'v26.0.0', '26.1.3', '26.13.1', '26.14.9', '26.15.0'])('names %s', (version) => {
    expect(isUnsafeNode(version)).toBe(true);
  });

  it.each(['20.9.0', '22.0.0', '22.15.0', '24.0.0', '24.14.1', '25.9.0', '26.15.1', '26.16.0', '27.0.0', '126.1.0', ''])('accepts %s', (version) => {
    expect(isUnsafeNode(version)).toBe(false);
  });

  it('gives the running version only when it is unsafe, and not for Electron', () => {
    expect(unsafeNodeVersion({ node: '26.13.1' })).toBe('26.13.1');
    expect(unsafeNodeVersion({ node: '26.15.1' })).toBeNull();
    expect(unsafeNodeVersion({ node: '26.13.1', electron: '44.0.0' })).toBeNull();
  });
});
