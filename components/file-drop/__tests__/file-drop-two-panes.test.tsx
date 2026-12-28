import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Two composers side by side in the Pro shell: files go to the one they were
// pasted into or dropped on, never to the other person's message.

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) => (values ? `${key}:${JSON.stringify(values)}` : key),
}));
vi.mock('@/i18n/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }), usePathname: () => '/pro' }));
vi.mock('@/lib/desktop/app-lock-state', () => ({ isAppLocked: () => false }));

const { useAuthStore } = await import('@/stores/auth-store');
const { setComposerFileTarget } = await import('@/lib/desktop/window-files');
const { FileDropHost } = await import('../file-drop-host');

const file = new File(['hello'], 'salary.pdf', { type: 'application/pdf' });
const left = vi.fn();
const right = vi.fn();
let cleanups: Array<() => void> = [];

function transfer() {
  return {
    types: ['Files'], files: [file], dropEffect: 'none',
    items: [{ kind: 'file', type: file.type, getAsFile: () => file, webkitGetAsEntry: () => ({ isFile: true, isDirectory: false }) }],
    getData: () => '',
  };
}

function drag(type: string, clientX: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX });
  Object.defineProperty(event, 'dataTransfer', { value: transfer() });
  act(() => { document.body.dispatchEvent(event); });
}

/** A pane 500 px wide with a composer in it, or with something else. */
function pane(x: number, focused: boolean, composer: boolean) {
  const body = document.createElement('div');
  body.setAttribute('data-pro-tab-body', `tab-${x}`);
  if (focused) body.setAttribute('data-pro-tab-focused', '');
  body.getBoundingClientRect = () => ({ left: x, right: x + 500, top: 36, bottom: 800, width: 500, height: 764, x, y: 36, toJSON: () => ({}) });
  body.innerHTML = composer ? '<div data-testid="email-composer"><input></div>' : '<input>';
  document.body.append(body);
  cleanups.push(() => body.remove());
  return body;
}

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({
    isAuthenticated: true, activeAccountId: null,
    client: { supportsFiles: () => true, supportsContacts: () => false, getMaxSizeUpload: () => 0, getMaxSizeAttachmentsPerEmail: () => 0 } as never,
  });
});
afterEach(() => {
  for (const cleanup of cleanups.reverse()) cleanup();
  cleanups = [];
  useAuthStore.setState({ isAuthenticated: false, client: null });
});

function twoComposers() {
  const a = pane(0, true, true);
  const b = pane(500, false, true);
  // The right one opened last, which used to win every time.
  cleanups.push(setComposerFileTarget(left, () => true, undefined, () => a.firstElementChild));
  cleanups.push(setComposerFileTarget(right, () => true, undefined, () => b.firstElementChild));
  return { a, b };
}

describe('files with two composers on screen', () => {
  it('pasted into one go to that one', () => {
    const { a, b } = twoComposers();
    render(<FileDropHost />);
    const paste = (into: Element) => {
      const event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: { files: [file], types: ['Files'] } });
      act(() => { into.querySelector('input')!.dispatchEvent(event); });
    };
    paste(a);
    expect(left).toHaveBeenCalledTimes(1);
    expect(right).not.toHaveBeenCalled();
    paste(b);
    expect(right).toHaveBeenCalledTimes(1);
  });

  it('dropped on a pane go to its composer, and the overlay covers that pane only', async () => {
    twoComposers();
    render(<FileDropHost />);
    drag('dragenter', 100);
    expect(screen.getByTestId('file-drop-overlay').style).toMatchObject({ left: '0px', width: '500px' });
    fireEvent.drop(document.querySelector('[data-drop-zone="attach-here"]')!, { dataTransfer: transfer() });
    await flush();
    expect(left).toHaveBeenCalledWith([file]);
    expect(right).not.toHaveBeenCalled();
  });

  it('follow the pointer to the other pane', async () => {
    twoComposers();
    render(<FileDropHost />);
    drag('dragenter', 100);
    drag('dragover', 700);
    expect(screen.getByTestId('file-drop-overlay').style).toMatchObject({ left: '500px', width: '500px' });
    fireEvent.drop(document.querySelector('[data-drop-zone="attach-here"]')!, { dataTransfer: transfer() });
    await flush();
    expect(right).toHaveBeenCalledWith([file]);
    expect(left).not.toHaveBeenCalled();
  });

  it('over a pane without a composer are not offered to the draft beside it', () => {
    const a = pane(0, true, true);
    pane(500, false, false);
    cleanups.push(setComposerFileTarget(left, () => true, undefined, () => a.firstElementChild));
    render(<FileDropHost />);
    drag('dragenter', 700);
    expect(document.querySelector('[data-drop-zone="attach-here"]')).toBeNull();
    expect(document.querySelector('[data-drop-zone="new-message"]')).not.toBeNull();
  });
});
