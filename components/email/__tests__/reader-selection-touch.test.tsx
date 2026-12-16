import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Selected text in a message on a touch screen: a long press selects and
// brings up the system's own bar, and iOS sends no contextmenu, so plugins'
// entries for the selection had no way in. Once a selection has settled and
// plugins have entries, a Selection actions button opens the same menu.

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));

import { ReaderSelectionMenu, useReaderSelectionMenu, watchBodySelection, BODY_SELECTION_DELAY_MS } from '../reader-selection-menu';
import { resetActions, setPluginActions } from '@/lib/plugin-sandbox/actions';

function Reader() {
  const menu = useReaderSelectionMenu();
  return <ReaderSelectionMenu menu={menu} />;
}

function bodyFrame(html: string) {
  const iframe = document.createElement('iframe');
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument!;
  doc.body.innerHTML = html;
  return { iframe, doc };
}

function select(doc: Document, el: Element) {
  const range = doc.createRange();
  range.selectNodeContents(el);
  const sel = doc.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  doc.dispatchEvent(new Event('selectionchange'));
}

let coarse = true;
beforeEach(() => {
  coarse = true;
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('coarse') ? coarse : false, media: query, addEventListener() {}, removeEventListener() {} }));
  setPluginActions('ai', 'AI', 'reader-selection-menu', [{ id: 'explain', label: 'Explain' }]);
});
afterEach(() => {
  cleanup();
  resetActions();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('the selection menu on a touch screen', () => {
  it('offers a button once text is selected, which opens the plugins\' entries', async () => {
    render(<Reader />);
    const { iframe, doc } = bodyFrame('<p>Invoice 4711 is due</p>');
    const stop = watchBodySelection(doc, iframe, { emailId: 'e1', onContextMenu: () => true });
    try {
      act(() => select(doc, doc.querySelector('p')!));
      expect(screen.queryByRole('button', { name: 'selection_actions' })).toBeNull();
      await act(async () => { await new Promise((r) => setTimeout(r, BODY_SELECTION_DELAY_MS + 50)); });
      const button = screen.getByRole('button', { name: 'selection_actions' });

      fireEvent.click(button);
      expect(screen.getByRole('menuitem', { name: /Explain/ })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'selection_actions' })).toBeNull();
    } finally {
      stop();
    }
  });

  it('has no button with a mouse, where right-click opens the menu', async () => {
    coarse = false;
    render(<Reader />);
    const { iframe, doc } = bodyFrame('<p>Invoice 4711 is due</p>');
    const stop = watchBodySelection(doc, iframe, { emailId: 'e1', onContextMenu: () => true });
    try {
      act(() => select(doc, doc.querySelector('p')!));
      await act(async () => { await new Promise((r) => setTimeout(r, BODY_SELECTION_DELAY_MS + 50)); });
      expect(screen.queryByRole('button', { name: 'selection_actions' })).toBeNull();
    } finally {
      stop();
    }
  });

  it('has no button without plugin entries, where the system bar has Copy', async () => {
    resetActions();
    render(<Reader />);
    const { iframe, doc } = bodyFrame('<p>Invoice 4711 is due</p>');
    const stop = watchBodySelection(doc, iframe, { emailId: 'e1', onContextMenu: () => true });
    try {
      act(() => select(doc, doc.querySelector('p')!));
      await act(async () => { await new Promise((r) => setTimeout(r, BODY_SELECTION_DELAY_MS + 50)); });
      expect(screen.queryByRole('button', { name: 'selection_actions' })).toBeNull();
    } finally {
      stop();
    }
  });
});
