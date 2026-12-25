import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JMAPClient } from '../jmap/client';
import { FLAG_COLORS, flagColorChanges, flagColorOf, flagStarClass } from '../flag-colors';

// Flag colors as RFC 9979 section 3 stores them: $mailflagbit0..2 next to $flagged (#2083).

describe('flagColorOf', () => {
  it.each([
    [[], 'red'],
    [['$mailflagbit0'], 'orange'],
    [['$mailflagbit1'], 'yellow'],
    [['$mailflagbit0', '$mailflagbit1'], 'green'],
    [['$mailflagbit2'], 'blue'],
    [['$mailflagbit0', '$mailflagbit2'], 'purple'],
    [['$mailflagbit1', '$mailflagbit2'], 'gray'],
  ])('reads %j on a starred message as %s', (bits, color) => {
    const keywords = Object.fromEntries([['$flagged', true], ...bits.map((bit) => [bit, true])]);
    expect(flagColorOf(keywords)).toBe(color);
  });

  it('gives no color when all three bits are set', () => {
    expect(flagColorOf({ $flagged: true, $mailflagbit0: true, $mailflagbit1: true, $mailflagbit2: true })).toBeUndefined();
  });

  it('ignores the bits on a message that is not starred', () => {
    expect(flagColorOf({ $mailflagbit2: true })).toBeUndefined();
  });
});

describe('flagColorChanges', () => {
  it('stars the message and sets exactly the color bits, each one back to its color', () => {
    for (const color of FLAG_COLORS) {
      const changes = flagColorChanges(color);
      expect(Object.keys(changes).sort()).toEqual(['$flagged', '$mailflagbit0', '$mailflagbit1', '$mailflagbit2']);
      expect(changes.$flagged).toBe(true);
      expect(flagColorOf(Object.fromEntries(Object.entries(changes).filter(([, on]) => on)))).toBe(color);
    }
  });
});

describe('flagStarClass', () => {
  it('keeps the usual star for a flag without color bits', () => {
    expect(flagStarClass('red')).toBe(flagStarClass(undefined));
    expect(flagStarClass('blue')).not.toBe(flagStarClass(undefined));
  });
});

describe('JMAPClient.toggleStar', () => {
  let captured: Array<[string, Record<string, unknown>, string]>;

  beforeEach(() => {
    captured = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      captured.push(...JSON.parse((init as { body: string }).body).methodCalls);
      return new Response(JSON.stringify({ methodResponses: [['Email/set', { updated: { e1: null } }, '0']] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
  });
  afterEach(() => vi.restoreAllMocks());

  function client(): JMAPClient {
    const c = new JMAPClient('https://jmap.example.com', 'user@example.com', 'pass');
    Object.assign(c, { apiUrl: 'https://jmap.example.com/api', accountId: 'primary', username: 'user@example.com' });
    return c;
  }
  const patch = () => (captured[0][1].update as Record<string, Record<string, unknown>>).e1;

  it('takes the color bits off with the star, in the given account', async () => {
    await client().toggleStar('e1', false, 'shared');
    expect(captured[0][1].accountId).toBe('shared');
    expect(patch()).toEqual({
      'keywords/$flagged': null,
      'keywords/$mailflagbit0': null,
      'keywords/$mailflagbit1': null,
      'keywords/$mailflagbit2': null,
    });
  });

  it('leaves the color bits alone when starring', async () => {
    await client().toggleStar('e1', true);
    expect(patch()).toEqual({ 'keywords/$flagged': true });
  });
});
