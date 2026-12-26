import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Editor } from '@tiptap/core';
import { RichTextEditor } from '../rich-text-editor';
import { composeTextStyle } from '../font-size';
import { COMPOSE_FONTS, composeFontFor } from '@/lib/compose-fonts';
import { PRESETTABLE_SETTINGS } from '@/lib/admin/policy-settings';
import { SETTINGS_SCHEMA, isAllowedSettingValue } from '@/lib/settings-schema';

// The compose toolbar's font menu, and the same fonts in "Font for new messages" (#2224).

const fontNames = COMPOSE_FONTS.map((font) => font.name);

async function setup(content = '<p>Hello world</p>') {
  let editor: Editor | null = null;
  render(<RichTextEditor content={content} onChange={() => {}} onEditorReady={(ed) => { editor = ed as unknown as Editor; }} />);
  await waitFor(() => expect(editor).not.toBeNull());
  return editor as unknown as Editor;
}

const fontButton = () => document.querySelector<HTMLButtonElement>('[data-toolbar-item="font"]')!;
const openMenu = () => {
  fireEvent.click(fontButton());
  return screen.getByRole('menu', { name: 'font.label' });
};
/** The font of the first piece of text, as the message is sent. Browsers and jsdom quote the names differently. */
const sentFont = (editor: Editor) => {
  const doc = new DOMParser().parseFromString(editor.getHTML(), 'text/html');
  return composeFontFor(doc.querySelector('span')?.style.fontFamily);
};

// jsdom has no layout: ProseMirror asks for one when it scrolls to the caret.
const range = Range.prototype as unknown as { getClientRects?: () => unknown; getBoundingClientRect?: () => unknown };
const real = { getClientRects: range.getClientRects, getBoundingClientRect: range.getBoundingClientRect };
beforeEach(() => {
  range.getClientRects = () => [];
  range.getBoundingClientRect = () => new DOMRect();
});
afterEach(() => { Object.assign(range, real); });

describe('the compose toolbar font menu', () => {
  it('offers the fixed fonts, each in its own font', async () => {
    await setup();
    const entries = within(openMenu()).getAllByRole('menuitemradio');
    expect(entries.map((el) => el.textContent)).toEqual(fontNames);
    expect(entries[fontNames.indexOf('Georgia')].style.fontFamily).toBe('Georgia, serif');
  });

  it.each(COMPOSE_FONTS)('sets $name on the selected text only', async ({ name }) => {
    const editor = await setup();
    act(() => { editor.commands.setTextSelection({ from: 1, to: 6 }); });
    fireEvent.click(within(openMenu()).getByRole('menuitemradio', { name }));
    expect(sentFont(editor)?.name).toBe(name);
    expect(editor.getHTML()).toMatch(/<\/span> world<\/p>$/);
    await waitFor(() => expect(fontButton()).toHaveAccessibleName(`font.label: ${name}`));
  });

  it('takes the font off again with Default and keeps the size', async () => {
    const editor = await setup();
    act(() => { editor.chain().selectAll().setFontFamily('Georgia, serif').setFontSize('18px').run(); });
    fireEvent.click(within(openMenu()).getByRole('menuitem', { name: 'compose_font.default' }));
    expect(editor.getHTML()).not.toContain('font-family');
    expect(editor.getHTML()).toContain('font-size: 18px');
  });

  it('reads the font of a reopened draft back, however it is quoted', async () => {
    const editor = await setup('<p><span style="font-family: &quot;Times New Roman&quot;,Times,serif">Hello</span></p>');
    act(() => { editor.commands.setTextSelection({ from: 1, to: 6 }); });
    await waitFor(() => expect(fontButton()).toHaveAccessibleName('font.label: Times New Roman'));
    const checked = within(openMenu()).getAllByRole('menuitemradio').filter((el) => el.getAttribute('aria-checked') === 'true');
    expect(checked.map((el) => el.textContent)).toEqual(['Times New Roman']);
  });

  it('drops a font it does not offer from pasted text', async () => {
    const editor = await setup('<p><span style="font-family: Papyrus, fantasy; color: red">Hello</span></p>');
    expect(editor.getHTML()).not.toContain('Papyrus');
    expect(editor.getHTML()).toContain('color: red');
  });
});

describe('"Font for new messages" with the same fonts', () => {
  it.each(COMPOSE_FONTS)('takes $name in the composer and in the settings a plugin may change', ({ stack }) => {
    expect(composeTextStyle(stack, undefined)).toEqual({ fontFamily: stack });
    expect(isAllowedSettingValue(SETTINGS_SCHEMA.composeFontFamily!, stack)).toBe(true);
  });

  it('offers them to the admin too', () => {
    const setting = PRESETTABLE_SETTINGS.find((entry) => entry.key === 'composeFontFamily')!;
    expect(setting.options!.slice(4)).toEqual(COMPOSE_FONTS.map(({ name, stack }) => ({ value: stack, label: name })));
  });
});
