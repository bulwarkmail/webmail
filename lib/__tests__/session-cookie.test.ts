import { describe, it, expect } from 'vitest';
import { sessionCookieName } from '@/lib/auth/session-cookie';

describe('session-cookie', () => {
  it('uses the bare legacy name for slot 0 (no suffix)', () => {
    expect(sessionCookieName(0)).toBe('jmap_session');
  });

  it('suffixes the slot number for slots > 0', () => {
    expect(sessionCookieName(1)).toBe('jmap_session_1');
    expect(sessionCookieName(49)).toBe('jmap_session_49');
  });
});
