import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { EmailTemplate } from '@/lib/template-types';

const render = vi.hoisted(() => ({ calls: [] as Array<{ subject: string; html: string; text: string }> }));
vi.mock('@/stores/template-store', () => ({
  renderTemplateWithPlugins: async (_id: string, rendered: { subject: string; html: string; text: string }) => {
    render.calls.push(rendered);
    return null;
  },
}));

import { templateContent } from '../compose-template';

const upload = async () => null;
const template = (body: string, isHTML: boolean) =>
  ({ id: 't', name: 'T', subject: 'Hi {{name}}', body, isHTML, placeholders: ['name'] }) as unknown as EmailTemplate;

describe('templateContent', () => {
  beforeEach(() => { render.calls = []; });

  it('puts a text template into a rich draft as paragraphs, and an HTML one as text into a plain draft (#1506)', async () => {
    expect(await templateContent(template('Dear {{name}},\nbye', false), { name: 'Ann & Bob' }, { plainTextMode: false, uploadImage: upload }))
      .toEqual({ subject: 'Hi Ann & Bob', body: '<p>Dear Ann &amp; Bob,<br>bye</p>' });
    expect((await templateContent(template('<p>Dear <b>{{name}}</b></p>', true), { name: 'Ann' }, { plainTextMode: true, uploadImage: upload })).body)
      .toBe('Dear Ann');
  });

  it('shows plugins the template as HTML and as text, whatever the draft\'s format', async () => {
    await templateContent(template('<p>Dear <b>{{name}}</b></p>', true), { name: 'Ann' }, { plainTextMode: true, uploadImage: upload });
    await templateContent(template('Say "hi" to {{name}}', false), { name: 'Ann' }, { plainTextMode: true, uploadImage: upload });
    await templateContent(template('Say "hi" to {{name}}', false), { name: 'Ann' }, { plainTextMode: false, uploadImage: upload });
    expect(render.calls.map(({ html, text }) => ({ html, text }))).toEqual([
      { html: '<p>Dear <b>Ann</b></p>', text: 'Dear Ann' },
      { html: '<p>Say "hi" to Ann</p>', text: 'Say "hi" to Ann' },
      { html: '<p>Say "hi" to Ann</p>', text: 'Say "hi" to Ann' },
    ]);
  });
});
