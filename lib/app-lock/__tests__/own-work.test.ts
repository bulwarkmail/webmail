import { beforeEach, describe, expect, it } from 'vitest';
import { joinOwnWork, ownerOfRow, ownWorkIn, ownWorkRows } from '../own-work';

const store = (state: unknown, version = 1) => JSON.stringify({ state, version });

describe('own work joined from two sessions', () => {
  it('keeps the templates of both, and the later text of one they share', () => {
    const joined = joinOwnWork('template-storage',
      store({ templates: [{ id: 'a', body: 'old' }, { id: 'b', body: 'only before' }], recentTemplateIds: ['a'] }),
      store({ templates: [{ id: 'c', body: 'new' }, { id: 'a', body: 'changed' }], recentTemplateIds: [] }));
    expect(JSON.parse(joined)).toEqual({
      state: { templates: [{ id: 'c', body: 'new' }, { id: 'a', body: 'changed' }, { id: 'b', body: 'only before' }], recentTemplateIds: ['a'] },
      version: 1,
    });
  });

  it('keeps every login\'s starred folders and every account\'s templates', () => {
    expect(JSON.parse(joinOwnWork('files-favorites-by-login', '{"a@x":["/A"],"b@x":["/B"]}', '{"a@x":["/New"]}'))).toEqual({ 'a@x': ['/New', '/A'], 'b@x': ['/B'] });
    const personal = JSON.parse(joinOwnWork('account-templates',
      store({ personal: { a: { templates: [{ id: '1' }], markerOnServer: true } } }, 1),
      store({ personal: { a: { templates: [{ id: '2' }], markerOnServer: false }, b: { templates: [] } } }, 2)));
    expect(personal.state.personal.a).toEqual({ templates: [{ id: '2' }, { id: '1' }], markerOnServer: true });
    // The store brings the older shape up to date.
    expect(personal.version).toBe(1);
  });

  it('takes each login\'s later tags with the unsent changes of both, and brings no deleted tag back', () => {
    const tags = (entries: object, pending: object[]) => ({ accountId: 'a', stored: { entries, extra: {}, patchable: true }, pending });
    const joined = JSON.parse(joinOwnWork('account-tags',
      JSON.stringify({ 'a@x': tags({ x: {}, y: {} }, [{ id: 'z', value: null }]), 'b@x': tags({ b: {} }, []) }),
      JSON.stringify({ 'a@x': tags({ y: {} }, [{ id: 'y', value: null }]) })));
    expect(joined).toEqual({ 'a@x': tags({ y: {} }, [{ id: 'z', value: null }, { id: 'y', value: null }]), 'b@x': tags({ b: {} }, []) });
  });

  it('takes a plugin\'s later value, with what only the older one has, and doesn\'t mix lists whose order may mean something', () => {
    expect(joinOwnWork('plugin:notes:@a:1', 'before', 'after')).toBe('after');
    expect(joinOwnWork('plugin:notes:@a:1', 'before', '')).toBe('before');
    expect(JSON.parse(joinOwnWork('plugin:notes:@a:all', '{"m1":"one","m2":"two","size":[1,2]}', '{"m2":"2","m3":"three","size":[3,4]}')))
      .toEqual({ m1: 'one', m2: '2', m3: 'three', size: [3, 4] });
    expect(JSON.parse(joinOwnWork('plugin:notes:@a:done', '{"done":true}', '{"done":false}'))).toEqual({ done: false });
  });
});

describe('rows of own work', () => {
  beforeEach(() => localStorage.clear());

  it('are one per account, and hold everything', () => {
    const values = {
      'files-favorites-by-login': '{"a@x":["/A"],"b@x":["/B"]}',
      'account-templates': store({ personal: { 'a@x': { templates: [1] }, 'b@x': { templates: [2] } }, browserListOwner: 'a@x' }),
      'plugin:notes:@a%40x:m1': 'note a',
      'plugin:notes:!allowed:@b%40x:': 'host value b',
      'plugin:old:key': 'of nobody',
      'template-storage': store({ templates: [] }),
      'settings-storage': 'not own work',
    };
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value);
    const rows = ownWorkRows(localStorage).filter((row) => row.name);
    const textOf = (owner: string | null) => rows.filter((row) => ownerOfRow(row.name) === owner).map((row) => row.text).join();
    expect(textOf('a@x')).toContain('note a');
    expect(textOf('a@x')).toContain('/A');
    expect(textOf('a@x')).not.toMatch(/\/B|host value b|\[2\]/);
    expect(textOf('b@x')).toContain('host value b');
    expect(textOf(null)).toContain('of nobody');
    // An empty store is nothing to seal.
    expect(rows.map((row) => row.text).join()).not.toContain('template-storage');
    expect(new Set(rows.map((row) => row.name)).size).toBe(rows.length);

    const back = new Map<string, string>();
    for (const row of rows) for (const [key, value] of ownWorkIn(row.name, row.text)!) back.set(key, back.has(key) ? joinOwnWork(key, back.get(key)!, value) : value);
    expect(JSON.parse(back.get('account-templates')!)).toEqual(JSON.parse(values['account-templates']));
    expect(JSON.parse(back.get('files-favorites-by-login')!)).toEqual(JSON.parse(values['files-favorites-by-login']));
    expect(back.get('plugin:notes:!allowed:@b%40x:')).toBe('host value b');
  });

  it('of anything else have no owner and are left as they are', () => {
    expect(ownerOfRow('contact-storage')).toBeNull();
    expect(ownerOfRow(undefined)).toBeNull();
    expect(ownWorkIn('contact-storage', '{}')).toBeNull();
  });
});
