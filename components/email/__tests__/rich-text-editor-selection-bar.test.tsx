import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import React from 'react';
import type { Editor } from '@tiptap/core';

import { RichTextEditor } from '../rich-text-editor';

// The bar over selected text shows only with a mouse: a touch selection
// brings up the system's own menu there.
let mouse = true;
const originalMatchMedia = window.matchMedia;
beforeAll(() => {
  // ProseMirror scrolls the selection into view; jsdom has no layout.
  if (!Element.prototype.getClientRects) {
    Element.prototype.getClientRects = () => [] as unknown as DOMRectList;
  }
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
  }
  window.matchMedia = ((query: string) => ({
    get matches() { return query.includes('pointer: fine') ? mouse : false; },
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
afterAll(() => { window.matchMedia = originalMatchMedia; });
beforeEach(() => { mouse = true; });

type Props = Partial<React.ComponentProps<typeof RichTextEditor>>;

function Host(props: Props & { onReady: (editor: Editor) => void }) {
  const [html, setHtml] = React.useState('<p>Hello world</p>');
  const { onReady, ...rest } = props;
  return (
    <RichTextEditor
      content={html}
      onChange={setHtml}
      onEditorReady={(ed) => onReady(ed as unknown as Editor)}
      selectionToolbar
      toolbarPlacement="hidden"
      {...rest}
    />
  );
}

async function setup(props: Props = {}) {
  let editor: Editor | null = null;
  const view = render(<Host {...props} onReady={(ed) => { editor = ed; }} />);
  await waitFor(() => expect(editor).not.toBeNull());
  return { ...view, editor: editor as unknown as Editor };
}

const bar = () => document.querySelector<HTMLElement>('[data-selection-format-bar]');

function selectWorld(editor: Editor) {
  act(() => {
    editor.view.dom.focus();
    editor.commands.setTextSelection({ from: 7, to: 12 });
  });
}

describe('the bar over selected text', () => {
  it('shows bold, italic, underline, the lists and link once text is selected, and bolds it', async () => {
    const { editor } = await setup();
    act(() => { editor.view.dom.focus(); });
    expect(bar()).toBeNull();

    selectWorld(editor);
    await waitFor(() => expect(bar()).not.toBeNull());
    const items = [...bar()!.querySelectorAll<HTMLButtonElement>('[data-selection-format]')].map((b) => b.dataset.selectionFormat);
    expect(items).toEqual(['bold', 'italic', 'underline', 'bullet-list', 'ordered-list', 'link']);
    // The keyboard has the shortcuts and Alt+F10; the bar keeps the text's focus.
    expect([...bar()!.querySelectorAll('button')].every((b) => b.tabIndex === -1)).toBe(true);

    const bold = bar()!.querySelector<HTMLButtonElement>('[data-selection-format="bold"]')!;
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    bold.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    fireEvent.click(bold);
    expect(editor.getHTML()).toContain('<strong>world</strong>');
    await waitFor(() => expect(bar()!.querySelector('[data-selection-format="bold"]')).toHaveAttribute('aria-pressed', 'true'));

    // A caret is no selection: the bar goes.
    act(() => { editor.commands.setTextSelection(3); });
    await waitFor(() => expect(bar()).toBeNull());
  });

  it('opens the link dialog for the selection', async () => {
    const { editor } = await setup();
    selectWorld(editor);
    await waitFor(() => expect(bar()).not.toBeNull());
    fireEvent.click(bar()!.querySelector('[data-selection-format="link"]')!);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('stays away on a touch screen, where the system menu is', async () => {
    mouse = false;
    const { editor } = await setup();
    selectWorld(editor);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(bar()).toBeNull();
  });

  it('stays away while the toolbar shows', async () => {
    const { editor } = await setup({ toolbarPlacement: 'top' });
    selectWorld(editor);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(bar()).toBeNull();
  });
});

describe('Alt+F10 with the toolbar folded away', () => {
  it('asks for the toolbar and moves into it once it shows', async () => {
    let editor: Editor | null = null;
    function Folded() {
      const [shown, setShown] = React.useState(false);
      return (
        <RichTextEditor
          content="<p>Hello</p>"
          onChange={() => {}}
          onEditorReady={(ed) => { editor = ed as unknown as Editor; }}
          toolbarPlacement={shown ? 'top' : 'hidden'}
          onShowToolbar={() => setShown(true)}
        />
      );
    }
    render(<Folded />);
    await waitFor(() => expect(editor).not.toBeNull());
    const ed = editor as unknown as Editor;
    act(() => { ed.view.dom.focus(); });
    act(() => { fireEvent.keyDown(ed.view.dom, { key: 'F10', altKey: true }); });
    const toolbar = screen.getByRole('toolbar', { name: 'formatting' });
    expect(toolbar.className).not.toMatch(/(^|\s)hidden(\s|$)/);
    expect(document.activeElement).toBe(toolbar.querySelector('[data-toolbar-item="font-size"]'));
  });
});
