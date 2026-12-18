import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTemplateStore, renderTemplateWithPlugins } from '../template-store';
import { useSettingsStore } from '../settings-store';
import { emptyPartition, useAccountTemplatesStore, type PersonalPartition } from '../account-templates-store';
import { clearAllHooks, templateHooks } from '@/lib/plugin-hooks';
import { mergeStoredTemplates } from '@/lib/template-merge';
import { parseSyncedTemplates } from '@/lib/template-utils';
import type { EmailTemplate } from '@/lib/template-types';

function makeTemplate(overrides: Partial<EmailTemplate> = {}): EmailTemplate {
  return {
    id: 'test-id',
    name: 'Test Template',
    subject: '',
    body: '',
    isHTML: false,
    category: '',
    isFavorite: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

beforeEach(() => {
  useTemplateStore.setState({
    templates: [],
    recentTemplateIds: [],
    deletedTemplateIds: {},
  });
});

describe('deleteTemplate', () => {
  it('records a tombstone so the deletion can propagate through sync', () => {
    useTemplateStore.setState({ templates: [makeTemplate({ id: 'a' })] });
    useTemplateStore.getState().deleteTemplate('a');

    const state = useTemplateStore.getState();
    expect(state.templates).toEqual([]);
    expect(Object.keys(state.deletedTemplateIds)).toEqual(['a']);
    expect(Date.parse(state.deletedTemplateIds.a)).not.toBeNaN();
  });
});

describe('applySyncedState', () => {
  it('merges by id on server loads instead of clobbering local templates', () => {
    useTemplateStore.setState({ templates: [makeTemplate({ id: 'local' })] });

    useTemplateStore.getState().applySyncedState(
      [makeTemplate({ id: 'remote' })],
      {},
      { merge: true }
    );

    const ids = useTemplateStore.getState().templates.map((t) => t.id).sort();
    expect(ids).toEqual(['local', 'remote']);
  });

  it('replaces wholesale on file imports', () => {
    useTemplateStore.setState({ templates: [makeTemplate({ id: 'local' })] });

    useTemplateStore.getState().applySyncedState(
      [makeTemplate({ id: 'imported' })],
      {},
      { merge: false }
    );

    expect(useTemplateStore.getState().templates.map((t) => t.id)).toEqual(['imported']);
  });

  it('leaves the store untouched when the blob has no templates array', () => {
    useTemplateStore.setState({ templates: [makeTemplate({ id: 'local' })] });

    useTemplateStore.getState().applySyncedState(undefined, undefined, { merge: true });

    expect(useTemplateStore.getState().templates.map((t) => t.id)).toEqual(['local']);
  });

  it('removes templates deleted on another device and prunes recents', () => {
    // Recent enough to be inside the tombstone TTL regardless of when this runs.
    const deletedAt = new Date(Date.now() - 1000).toISOString();
    useTemplateStore.setState({
      templates: [makeTemplate({ id: 'a' }), makeTemplate({ id: 'b' })],
      recentTemplateIds: ['a', 'b'],
    });

    useTemplateStore.getState().applySyncedState(
      [makeTemplate({ id: 'b' })],
      { a: deletedAt },
      { merge: true }
    );

    const state = useTemplateStore.getState();
    expect(state.templates.map((t) => t.id)).toEqual(['b']);
    expect(state.recentTemplateIds).toEqual(['b']);
    expect(state.deletedTemplateIds).toEqual({ a: deletedAt });
  });
});

describe('another tab writing templates', () => {
  it('reloads the list so this tab does not overwrite the other tab\'s template', async () => {
    useTemplateStore.setState({ templates: [makeTemplate({ id: 'mine' })] });

    // What the other tab's persist middleware writes after adding a template.
    const otherTab = JSON.stringify({
      state: {
        templates: [makeTemplate({ id: 'mine' }), makeTemplate({ id: 'theirs' })],
        recentTemplateIds: [],
        deletedTemplateIds: {},
      },
      version: 1,
    });
    window.localStorage.setItem('template-storage', otherTab);
    window.dispatchEvent(new StorageEvent('storage', {
      key: 'template-storage',
      newValue: otherTab,
      storageArea: window.localStorage,
    }));
    await vi.waitFor(() => {
      expect(useTemplateStore.getState().templates.map((t) => t.id)).toEqual(['mine', 'theirs']);
    });
  });
});

describe('templates kept in the account', () => {
  // An account that keeps its templates in its own Inbox metadata (Stalwart
  // 1.0) takes them out of the settings-sync blob once its marker entry is on
  // the server; until then, and for accounts without, the blob syncs the
  // browser's list as before.

  const tpl = (id: string, name = id, updatedAt = '2026-10-01T00:00:00.000Z'): EmailTemplate => ({
    id, name, subject: '', body: '', isHTML: false, category: '', isFavorite: false,
    createdAt: '2026-10-01T00:00:00.000Z', updatedAt,
  });

  const copy = (templates: EmailTemplate[], extra: Partial<PersonalPartition> = {}): PersonalPartition => ({ ...emptyPartition(), templates, ...extra });

  beforeEach(() => {
    useTemplateStore.setState({ templates: [tpl('browser-1', 'Browser')], recentTemplateIds: [], deletedTemplateIds: {} });
    useAccountTemplatesStore.setState({ personal: {}, teams: {}, active: null, browserListOwner: null });
  });

  const push = () => JSON.parse(useSettingsStore.getState().exportSettings({ forSync: true }));

  describe('the settings blob', () => {
    it('carries the browser\'s templates for an account without its own copy, as before', () => {
      useAccountTemplatesStore.setState({ active: 'old@server' });
      expect(push().templates.map((t: EmailTemplate) => t.name)).toEqual(['Browser']);
      expect(push().templatesInMetadata).toBeUndefined();
    });

    it('keeps carrying them until the account\'s marker is on the server', () => {
      useAccountTemplatesStore.setState({ active: 'new@server', personal: { 'new@server': copy([tpl('acc-1', 'In the account')]) } });
      expect(push().templates.map((t: EmailTemplate) => t.name)).toEqual(['Browser']);
      expect(push().templatesInMetadata).toBeUndefined();
    });

    it('leaves them out once the marker is on the server, and the stored blob drops its copy', () => {
      useAccountTemplatesStore.setState({ active: 'new@server', personal: { 'new@server': copy([tpl('acc-1', 'In the account')], { markerOnServer: true }) } });
      const blob = push();
      expect(blob.templates).toBeUndefined();
      expect(blob.templatesInMetadata).toBe(true);

      const stored = { theme: 'dark', templates: [tpl('old', 'Old copy')], deletedTemplateIds: {} };
      const saved = mergeStoredTemplates(stored, blob);
      expect(saved.templates).toBeUndefined();
      expect(saved.deletedTemplateIds).toBeUndefined();
      expect(saved.templatesInMetadata).toBe(true);
    });

    it('exports the account\'s own templates to a settings file', () => {
      useAccountTemplatesStore.setState({ active: 'new@server', personal: { 'new@server': copy([tpl('acc-1', 'In the account')], { markerOnServer: true }) } });
      const file = JSON.parse(useSettingsStore.getState().exportSettings());
      expect(file.templates.map((t: EmailTemplate) => t.name)).toEqual(['In the account']);
    });

    it('merges a blob loaded for an account with its own copy into that copy too, tombstones applied', () => {
      useAccountTemplatesStore.setState({
        personal: { 'new@server': copy([tpl('acc-1', 'In the account'), tpl('gone', 'Deleted elsewhere')]) },
      });
      useSettingsStore.getState().importSettings(JSON.stringify({
        templates: [tpl('blob-1', 'From the blob'), tpl('blob-dead', 'Deleted later')],
        deletedTemplateIds: { gone: '2026-10-09T00:00:00.000Z', 'blob-dead': '2026-10-09T00:00:00.000Z' },
      }), { serverAccountId: 'new@server' });
      expect(useAccountTemplatesStore.getState().personal['new@server'].templates.map((t) => t.id).sort()).toEqual(['acc-1', 'blob-1']);
      // The browser's list merges it as before.
      expect(useTemplateStore.getState().templates.map((t) => t.name).sort()).toEqual(['Browser', 'From the blob']);
    });

    it('merges a blob into the browser\'s list for an account without, as before', () => {
      useSettingsStore.getState().importSettings(JSON.stringify({ templates: [tpl('blob-1', 'From the blob')], deletedTemplateIds: {} }), { serverAccountId: 'old@server' });
      expect(useTemplateStore.getState().templates.map((t) => t.name).sort()).toEqual(['Browser', 'From the blob']);
    });

    it('adds the templates of an imported settings file to the active account\'s copy, never replacing it', () => {
      useAccountTemplatesStore.setState({ active: 'new@server', personal: { 'new@server': copy([tpl('acc-1', 'Kept')]) } });
      useSettingsStore.getState().importSettings(JSON.stringify({ templates: [tpl('file-1', 'From the file')], deletedTemplateIds: {} }));
      const names = useAccountTemplatesStore.getState().personal['new@server'].templates.map((t) => t.name).sort();
      expect(names).toEqual(['From the file', 'Kept']);
      expect(useTemplateStore.getState().templates.map((t) => t.name)).toEqual(['Browser']);
    });
  });

  describe('changes', () => {
    it('move updatedAt past the previous value when this clock is behind', () => {
      const ahead = new Date(Date.now() + 3_600_000).toISOString();
      useTemplateStore.setState({ templates: [tpl('a', 'A', ahead)] });
      useTemplateStore.getState().updateTemplate('a', { name: 'Edited' });
      expect(Date.parse(useTemplateStore.getState().templates[0].updatedAt)).toBe(Date.parse(ahead) + 1);
      useTemplateStore.getState().deleteTemplate('a');
      expect(Date.parse(useTemplateStore.getState().deletedTemplateIds.a)).toBe(Date.parse(ahead) + 2);
    });

    it('date a synced template without updatedAt at a fixed early time, so it never beats a dated copy', () => {
      const [parsed] = parseSyncedTemplates([{ id: 'x', name: 'No date' }])!;
      expect(parsed.updatedAt).toBe('1970-01-01T00:00:00.000Z');
    });
  });
});

describe('plugins', () => {
  const DATA = { name: 'Greeting', category: 'Work', subject: 'Hi', body: 'Hello', isHTML: false, isFavorite: false, placeholders: [] };

  describe('template plugin hooks', () => {
    beforeEach(() => {
      useTemplateStore.setState({ templates: [], recentTemplateIds: [], deletedTemplateIds: {} });
    });
    afterEach(() => clearAllHooks());

    it('reports created, duplicated, changed and deleted templates', () => {
      const created = vi.fn();
      const updated = vi.fn();
      const deleted = vi.fn();
      templateHooks.onTemplateCreate.register('test', created);
      templateHooks.onTemplateUpdate.register('test', updated);
      templateHooks.onTemplateDelete.register('test', deleted);
      const store = useTemplateStore.getState();

      const t = store.addTemplate(DATA as never);
      expect(created).toHaveBeenCalledWith({ id: t.id, name: 'Greeting', category: 'Work', subject: 'Hi', body: 'Hello', isHTML: false });

      const copy = store.duplicateTemplate(t.id)!;
      expect(created).toHaveBeenLastCalledWith(expect.objectContaining({ id: copy.id }));

      store.updateTemplate(t.id, { subject: 'Hey' });
      expect(updated).toHaveBeenCalledWith(expect.objectContaining({ id: t.id, subject: 'Hey' }));

      store.deleteTemplate(t.id);
      store.deleteTemplate(t.id);
      expect(deleted).toHaveBeenCalledTimes(1);
      expect(deleted).toHaveBeenCalledWith({ templateId: t.id });
    });

    it('reports how many templates an import added, and nothing for a failed one', () => {
      const imported = vi.fn();
      templateHooks.onTemplatesImport.register('test', imported);
      useTemplateStore.getState().importTemplates('not json');
      expect(imported).not.toHaveBeenCalled();

      const json = JSON.stringify({ type: 'webmail-templates', version: 1, templates: [{ ...DATA, id: 'x' }] });
      const { count } = useTemplateStore.getState().importTemplates(json);
      expect(count).toBe(1);
      expect(imported).toHaveBeenCalledWith({ count: 1 });
    });

    it('renders through plugins only when one listens, and keeps fields a plugin got wrong', async () => {
      const input = { subject: 'Hi', html: '<p>Hello</p>', text: 'Hello' };
      expect(await renderTemplateWithPlugins('t1', input)).toBeNull();

      templateHooks.onTemplateRender.register('test', (value: typeof input) => ({ ...value, subject: 42, html: '<p>Changed</p>', text: 'Changed too' }));
      expect(await renderTemplateWithPlugins('t1', input)).toEqual({ subject: 'Hi', html: '<p>Changed</p>', text: 'Changed too' });
    });

    // The composer takes the text in plain-text mode and the HTML in rich mode.
    it('makes the text from the HTML when a plugin changed only the HTML', async () => {
      const input = { subject: 'Hi', html: '<p>Hello</p>', text: 'Hello' };
      templateHooks.onTemplateRender.register('test', (value: typeof input) => ({ ...value, html: '<p>Hello &amp; welcome</p><p>Ann</p>', text: 42 }));
      expect(await renderTemplateWithPlugins('t1', input)).toEqual({
        subject: 'Hi', html: '<p>Hello &amp; welcome</p><p>Ann</p>', text: 'Hello & welcome\n\nAnn',
      });
    });

    it('makes the HTML from the text when a plugin changed only the text', async () => {
      const input = { subject: 'Hi', html: '<p>Hello</p>', text: 'Hello' };
      templateHooks.onTemplateRender.register('test', (value: typeof input) => ({ ...value, text: 'Hello <team>\nAnn' }));
      expect(await renderTemplateWithPlugins('t1', input)).toEqual({
        subject: 'Hi', html: '<p>Hello &lt;team&gt;<br>Ann</p>', text: 'Hello <team>\nAnn',
      });
    });
  });
});
