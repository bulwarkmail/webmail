import { describe, it, expect } from 'vitest';
import { checkPluginManifest } from '../extension-package';
import { effectiveSettings } from '../plugin-settings';
import { fieldHelp, fieldProblem, groupFields, isFieldShown, listValue, selectOptions, type PluginField } from '../plugin-setting-fields';
import { isOrdinarySetting } from '../plugin-secrets/sealed';

const BASE = {
  id: 'demo-plugin', name: 'Demo', version: '1.0.0', author: 'me', description: 'd',
  type: 'hook', permissions: ['email:read'], entrypoint: 'index.js',
};

const EVERY_OPTION = {
  mode: {
    type: 'select', label: 'settings.mode', default: 'fast', group: 'settings.group.main',
    options: ['fast', { value: 'careful', label: 'settings.mode.careful' }],
    help: { text: 'settings.mode.help', url: 'https://example.org/modes' },
  },
  size: { type: 'number', label: 'Size', default: 160, min: 16, max: 512, step: 8, unit: 'px', placeholder: '160' },
  note: { type: 'string', label: 'Note', default: '', multiline: true, placeholder: 'Write here', required: false },
  code: { type: 'string', label: 'Code', default: 'AB-1', pattern: '[A-Z]{2}-\\d+', error: 'settings.code.error', visibleWhen: { mode: 'careful' } },
  token: { type: 'secret', label: 'Token', default: '', required: true },
  domains: { type: 'list', label: 'Domains', default: ['Example.org', '@corp.example'], items: 'domain', placeholder: 'example.org' },
  on: { type: 'boolean', label: 'On', default: true, visibleWhen: { mode: ['fast', 'careful'] }, help: 'Plain help' },
};

describe('settingsSchema in the manifest', () => {
  it('takes every new option and keeps it', () => {
    const { manifest, errors } = checkPluginManifest({ ...BASE, settingsSchema: EVERY_OPTION });

    expect(errors).toEqual([]);
    const schema = manifest!.settingsSchema!;
    expect(schema.mode.options).toEqual(['fast', { value: 'careful', label: 'settings.mode.careful' }]);
    expect(schema.mode.group).toBe('settings.group.main');
    expect(schema.mode.help).toEqual({ text: 'settings.mode.help', url: 'https://example.org/modes' });
    expect(schema.size).toMatchObject({ step: 8, unit: 'px', placeholder: '160' });
    expect(schema.note.multiline).toBe(true);
    expect(schema.code).toMatchObject({ pattern: '[A-Z]{2}-\\d+', error: 'settings.code.error', visibleWhen: { mode: 'careful' } });
    expect(schema.token).toMatchObject({ type: 'secret', required: true });
    // The default is stored tidied: lower case, no leading @.
    expect(schema.domains).toMatchObject({ type: 'list', items: 'domain', default: ['example.org', 'corp.example'] });
  });

  it('keeps old manifests as they were', () => {
    const old = { mode: { type: 'select', label: 'Mode', default: 'a', options: ['a', 'b'] }, n: { type: 'number', label: 'N', default: 2 } };
    const { manifest, errors } = checkPluginManifest({ ...BASE, settingsSchema: old });

    expect(errors).toEqual([]);
    expect(manifest!.settingsSchema).toEqual(old);
  });

  it.each([
    [{ type: 'select', label: 'M', default: 'x', options: [{ value: 'a' }] }, /default must be one of its options/],
    [{ type: 'select', label: 'M', default: 'a', options: [{ label: 'A' }] }, /options must be a non-empty list/],
    [{ type: 'string', label: 'S', default: '', pattern: '([' }, /pattern is not a valid regular expression/],
    [{ type: 'boolean', label: 'B', default: true, pattern: 'x' }, /pattern is for string and list fields/],
    [{ type: 'number', label: 'N', default: 1, step: 0 }, /step must be a number above 0/],
    [{ type: 'string', label: 'S', default: '', visibleWhen: { missing: true } }, /names "missing"/],
    [{ type: 'string', label: 'S', default: '', help: { url: 'javascript:alert(1)' } }, /help needs a text and an https url/],
    [{ type: 'list', label: 'L', default: 'a,b' }, /default must be a list of strings/],
    [{ type: 'list', label: 'L', default: ['not a domain'], items: 'domain' }, /would refuse/],
    [{ type: 'list', label: 'L', default: [], items: 'phone' }, /items must be text, email or domain/],
    [{ type: 'number', label: 'N', default: 1, multiline: true }, /multiline is for string fields/],
  ])('refuses %j', (field, message) => {
    const { errors } = checkPluginManifest({ ...BASE, settingsSchema: { f: field } });

    expect(errors.join('\n')).toMatch(message);
  });
});

describe('configSchema in the manifest', () => {
  it('takes the same new options, plain option strings and list fields', () => {
    const { manifest, errors } = checkPluginManifest({
      ...BASE,
      configSchema: {
        level: { type: 'select', label: 'Level', options: ['off', { value: 'warn', label: 'Warn' }] },
        domains: { type: 'list', label: 'Domains', items: 'domain', group: 'Trust', placeholder: 'example.org' },
        url: { type: 'string', label: 'URL', pattern: 'https://.+', error: 'Starts with https://', visibleWhen: { level: 'warn' } },
      },
    });

    expect(errors).toEqual([]);
    expect(manifest!.configSchema!.domains).toMatchObject({ type: 'list', items: 'domain', group: 'Trust' });
  });

  it('refuses a broken pattern or visibleWhen', () => {
    const { errors } = checkPluginManifest({
      ...BASE,
      configSchema: { url: { type: 'string', label: 'URL', pattern: '(', visibleWhen: { nope: 1 } } },
    });

    expect(errors.join('\n')).toMatch(/configSchema\.url\.pattern/);
    expect(errors.join('\n')).toMatch(/configSchema\.url\.visibleWhen/);
  });

  it('stores an admin list as an ordinary value the plugin may read, not as a secret', () => {
    expect(isOrdinarySetting({ type: 'list' } as never)).toBe(true);
    expect(isOrdinarySetting({ type: 'secret' } as never)).toBe(false);
  });
});

describe('field values', () => {
  const schema = checkPluginManifest({ ...BASE, settingsSchema: EVERY_OPTION }).manifest!.settingsSchema! as Record<string, PluginField>;

  it('shows option labels, and the value where there is none', () => {
    expect(selectOptions(schema.mode)).toEqual([
      { value: 'fast', label: 'fast' },
      { value: 'careful', label: 'settings.mode.careful' },
    ]);
  });

  it('shows a field only while the field it depends on has the value', () => {
    expect(isFieldShown('code', schema, { mode: 'fast' })).toBe(false);
    expect(isFieldShown('code', schema, { mode: 'careful' })).toBe(true);
    expect(isFieldShown('on', schema, { mode: 'fast' })).toBe(true);
    expect(isFieldShown('on', schema, { mode: 'other' })).toBe(false);
  });

  it('hides a field whose controlling field is hidden itself', () => {
    const chain: Record<string, PluginField> = {
      a: { type: 'boolean', label: 'A' },
      b: { type: 'boolean', label: 'B', visibleWhen: { a: true } },
      c: { type: 'string', label: 'C', visibleWhen: { b: true } },
    };
    expect(isFieldShown('c', chain, { a: false, b: true })).toBe(false);
    expect(isFieldShown('c', chain, { a: true, b: true })).toBe(true);
  });

  it('groups fields in manifest order', () => {
    expect(groupFields(schema)).toEqual([
      { group: 'settings.group.main', keys: ['mode'] },
      { group: null, keys: ['size', 'note', 'code', 'token', 'domains', 'on'] },
    ]);
  });

  it('says what is wrong with a value', () => {
    expect(fieldProblem(schema.size, '600')).toEqual({ code: 'number', min: 16, max: 512 });
    expect(fieldProblem(schema.size, 'abc')).toEqual({ code: 'number', min: 16, max: 512 });
    expect(fieldProblem(schema.size, '20')).toEqual({ code: 'step', step: 8 });
    expect(fieldProblem(schema.size, '24')).toBeNull();
    expect(fieldProblem(schema.code, 'ab-1')).toEqual({ code: 'pattern' });
    expect(fieldProblem(schema.code, 'AB-12')).toBeNull();
    expect(fieldProblem(schema.token, '  ')).toEqual({ code: 'required' });
    expect(fieldProblem(schema.note, '')).toBeNull();
    expect(fieldProblem(schema.domains, ['example.org', 'https://x.org/path'])).toEqual({ code: 'domain', entry: 'https://x.org/path' });
    expect(fieldProblem({ type: 'list', label: 'L', items: 'email' }, ['a@b'])).toEqual({ code: 'email', entry: 'a@b' });
  });

  it('turns text from a former text field into list entries', () => {
    expect(listValue(schema.domains, 'Example.org, @corp.example;example.org\nfoo.net')).toEqual(['example.org', 'corp.example', 'foo.net']);
  });

  it('gives the plugin a valid list, secret and labelled select value', () => {
    const settings = effectiveSettings({
      settingsSchema: schema as never,
      settings: { domains: 'a.org,b.org', token: 42, mode: 'careful' },
    });
    expect(settings.domains).toEqual(['a.org', 'b.org']);
    expect(settings.token).toBe('');
    expect(settings.mode).toBe('careful');
  });

  it('reads help as text and link', () => {
    expect(fieldHelp(schema.on)).toEqual({ text: 'Plain help' });
    expect(fieldHelp(schema.mode)).toEqual({ text: 'settings.mode.help', url: 'https://example.org/modes' });
  });
});
