/**
 * A plugin that writes in a loop is stopped; what a person or a plugin's
 * first sync does is not.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';
import { useAuthStore } from '@/stores/auth-store';
import { dispatchApiCall } from '../plugin-sandbox/host-api';
import { resetPluginRateLimits } from '../plugin-sandbox/host-api-input';
import { WRITE_RATES } from '../plugin-sandbox/api-method';

const writer = (id: string) => ({
  id, name: id, version: '1.0.0', author: '', description: '', type: 'hook', entrypoint: 'index.js', enabled: true, status: 'running', settings: {},
  permissions: ['email:write', 'calendar:write', 'calendar:respond'], grantedPermissions: ['email:write', 'calendar:write', 'calendar:respond'],
}) as unknown as InstalledPlugin;
const outcome = (id: string, method: string, ...args: unknown[]) => dispatchApiCall(writer(id), method, args).then(() => 'ok', (err: Error) => err.message);
const LIMITED = /too many calls, try again in/;

const setKeyword = vi.fn(async () => {});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  resetPluginRateLimits();
  setKeyword.mockClear();
  useAuthStore.setState({ client: { setKeyword } as never });
});
afterEach(() => vi.useRealTimers());

describe('writing calls of a plugin', () => {
  it('stop once a plugin makes far more than anyone would, and come back after the wait', async () => {
    const { max } = WRITE_RATES.keywords;
    for (let i = 0; i < max; i++) await dispatchApiCall(writer('a'), 'email.setKeyword', ['e1', '$done']);
    expect(setKeyword).toHaveBeenCalledTimes(max);

    // The same limit whichever name the call has.
    expect(await outcome('a', 'email.setKeyword', 'e1', '$done')).toMatch(LIMITED);
    expect(await outcome('a', 'jmap.setKeyword', 'e1', '$done')).toMatch(LIMITED);
    // Another plugin has its own.
    expect(await outcome('b', 'email.setKeyword', 'e1', '$done')).toBe('ok');
    vi.setSystemTime(Date.now() + 60_001);
    expect(await outcome('a', 'email.setKeyword', 'e1', '$done')).toBe('ok');
  });

  it('let a first sync of a large address book through in one go', async () => {
    // Refused for its input, after the limit counted it.
    for (let i = 0; i < 800; i++) expect(await outcome('birthdays', 'calendar.createEvent', null)).not.toMatch(LIMITED);
    for (let i = 0; i < 200; i++) await outcome('birthdays', 'calendar.updateEvent', '', {});
    expect(await outcome('birthdays', 'calendar.deleteEvent', '')).toBe('calendar.deleteEvent: too many calls, try again in a few minutes');
    vi.setSystemTime(Date.now() + 10 * 60_000 + 1);
    expect(await outcome('birthdays', 'calendar.createEvent', null)).not.toMatch(LIMITED);
  });

  it('send few answers to organizers in a row', async () => {
    for (let i = 0; i < 10; i++) expect(await outcome('a', 'calendar.respond', '', 'accepted')).not.toMatch(LIMITED);
    expect(await outcome('a', 'calendar.respond', '', 'accepted')).toMatch(LIMITED);
  });
});
