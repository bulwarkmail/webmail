import { act, render, renderHook, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useRef } from 'react';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { useProofreading } from '../proofreading/use-proofreading';
import { createTextCheckExtension, drawnIssues } from '../proofreading/text-check-extension';

// Switching to plain text keeps the text, so no new check runs and nothing
// else tells the hook to read the issues again: they were read while the
// textarea wasn't there, which showed "no issues" until the next key press.

vi.mock('@/lib/plugin-sandbox/checkers', () => {
  const checker = [{ pluginId: 'p', id: 'c', label: 'C', mode: 'typing', kinds: [] }];
  return {
    allCheckers: () => checker,
    subscribeCheckers: () => () => {},
    registerCheckTarget: () => () => {},
    dispatchCheck: vi.fn(),
    dispatchCheckerAction: vi.fn(),
  };
});
const host = vi.hoisted(() => ({ changed: () => {} }));
vi.mock('@/lib/proofreading/composer-proofreader', () => ({
  ComposerProofreader: class {
    constructor(private deps: { readSegments: () => Array<{ id: string; text: string; start: number }>; onChange: () => void }) { host.changed = () => deps.onChange(); }
    issues() { return this.deps.readSegments().map((s) => ({ key: s.id, from: s.start, to: s.start + 1, kind: 'spelling', annotation: { message: '', replacements: [], text: s.text.slice(0, 1) } })); }
    status() { return { available: true }; }
    browserSpellcheck() { return true; }
    edited() {}
    sync() {}
    gateChanged() {}
    dispose() {}
  },
}));

const NO_OWN = { current: {} };

function Composer({ plain }: { plain: boolean }) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const { issues } = useProofreading({ composerId: 'c1', sessionKey: 'k1', editor: null, textareaRef, plainTextMode: plain, ownOptions: NO_OWN } as never);
  return (
    <>
      <output data-testid="count">{issues.length}</output>
      {plain && <textarea ref={textareaRef} defaultValue="I will recieve it" />}
    </>
  );
}

describe('useProofreading on a switch to plain text', () => {
  it('reads the issues again once the textarea is there', () => {
    const { rerender } = render(<Composer plain={false} />);
    expect(screen.getByTestId('count')).toHaveTextContent('0');
    act(() => { rerender(<Composer plain />); });
    expect(screen.getByTestId('count')).toHaveTextContent('1');
  });
});

describe('useProofreading in rich text', () => {
  it('draws an underline again once the word is as it was', () => {
    const editor = new Editor({
      element: document.createElement('div'),
      extensions: [StarterKit, createTextCheckExtension(() => ({ onOpen: () => {} }))],
      content: '<p>recieve</p>',
    });
    const textareaRef = { current: null };
    const { result, unmount } = renderHook(() => useProofreading({ composerId: 'c2', sessionKey: 'k2', editor, textareaRef, plainTextMode: false, ownOptions: NO_OWN } as never));
    expect(drawnIssues(editor.state)).toHaveLength(1);
    act(() => {
      editor.view.dispatch(editor.state.tr.insertText('x', 1, 2));
      editor.view.dispatch(editor.state.tr.insertText('r', 1, 2));
    });
    expect(result.current.issues).toHaveLength(0);
    act(() => host.changed());
    expect(drawnIssues(editor.state)).toHaveLength(1);
    expect(result.current.issues).toHaveLength(1);
    unmount();
    editor.destroy();
  });
});
