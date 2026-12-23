import { afterEach, describe, expect, it, vi } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { replaceOwnContent } from '@/lib/plugin-sandbox/composer-edit';
import { TablePaste } from '../table-paste';

const nest = (open: string, close = '') => open.repeat(3000) + close.repeat(3000);
const CODE = `<p>{"a":"b=c",${'{([x])},'.repeat(200)}"z":1}</p>`;

function makeEditor() {
  return new Editor({ element: document.createElement('div'), extensions: [StarterKit, TablePaste], content: '<p></p>' });
}

/** What reaches a parser through innerHTML or DOMParser while `run` runs. */
function parsed(run: () => void): string {
  const seen: string[] = [];
  const setter = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')!.set!;
  vi.spyOn(Element.prototype, 'innerHTML', 'set').mockImplementation(function (this: Element, html: string) {
    seen.push(html);
    setter.call(this, html);
  });
  const parse = DOMParser.prototype.parseFromString;
  vi.spyOn(DOMParser.prototype, 'parseFromString').mockImplementation(function (this: DOMParser, html, type) {
    seen.push(String(html));
    return parse.call(this, html, type);
  });
  run();
  return seen.join('\n');
}

afterEach(() => vi.restoreAllMocks());

describe('CSS nested too deep in what is put into a message', () => {
  const deep = {
    'a style sheet beside a table': `<style>${nest('a{')}</style><table><tr><td>Hello</td></tr></table>`,
    'a style attribute': `<p style="color:${nest('rgb(from ', ' r g b)')}">Hello</p>`,
  };

  for (const [name, html] of Object.entries(deep)) {
    it(`reaches no parser when ${name} is pasted`, () => {
      const editor = makeEditor();
      const seen = parsed(() => editor.view.pasteHTML(html, new Event('paste') as ClipboardEvent));
      expect(seen).toContain('Hello');
      expect(seen).not.toMatch(/a\{a\{|\(from rgb\(/);
      expect(editor.getText()).toContain('Hello');
      editor.destroy();
    });

    it(`reaches no parser when a plugin writes ${name}`, () => {
      const editor = makeEditor();
      const seen = parsed(() => replaceOwnContent(editor, html));
      expect(seen).toContain('Hello');
      expect(seen).not.toMatch(/a\{a\{|\(from rgb\(/);
      editor.destroy();
    });
  }

  it('leaves pasted code and code from a plugin as it is', () => {
    const text = CODE.replace(/<\/?p>/g, '');
    const editor = makeEditor();
    editor.view.pasteHTML(CODE, new Event('paste') as ClipboardEvent);
    expect(editor.getText()).toBe(text);
    replaceOwnContent(editor, CODE);
    expect(editor.getText().trim()).toBe(text);
    editor.destroy();
  });
});
