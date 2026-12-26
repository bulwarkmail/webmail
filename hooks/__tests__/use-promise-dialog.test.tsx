import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { usePromiseDialog } from '../use-promise-dialog';
import { useConfirmDialog } from '../use-confirm-dialog';
import { usePromptDialog } from '../use-prompt-dialog';

describe('usePromiseDialog', () => {
  it('opens with the request and resolves with the answer', async () => {
    const { result } = renderHook(() => usePromiseDialog<{ q: string }, number>(-1));
    expect(result.current.request).toBeNull();
    let pending!: Promise<number>;
    act(() => { pending = result.current.open({ q: 'how many' }); });
    expect(result.current.request).toEqual({ q: 'how many' });
    act(() => { result.current.answer(3); result.current.close(); });
    await expect(pending).resolves.toBe(3);
    expect(result.current.request).toBeNull();
  });

  it('resolves with the dismissed value when closed without an answer', async () => {
    const { result } = renderHook(() => usePromiseDialog<string, string | null>(null));
    let pending!: Promise<string | null>;
    act(() => { pending = result.current.open('name'); });
    act(() => { result.current.close(); });
    await expect(pending).resolves.toBeNull();
  });

  it('resolves with the dismissed value when another request takes its place', async () => {
    const { result } = renderHook(() => usePromiseDialog<string, boolean>(false));
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => { first = result.current.open('this one?'); });
    act(() => { second = result.current.open('or this?'); });
    await expect(first).resolves.toBe(false);
    act(() => { result.current.answer(true); });
    await expect(second).resolves.toBe(true);
  });

  it('resolves with the dismissed value when unmounted while open', async () => {
    const { result, unmount } = renderHook(() => usePromiseDialog<string, boolean>(false));
    let pending!: Promise<boolean>;
    act(() => { pending = result.current.open('sure?'); });
    unmount();
    await expect(pending).resolves.toBe(false);
  });

  it('answers once: a later close does not change the result', async () => {
    const { result } = renderHook(() => usePromiseDialog<string, boolean>(false));
    let pending!: Promise<boolean>;
    act(() => { pending = result.current.open('sure?'); });
    act(() => { result.current.answer(true); });
    act(() => { result.current.close(); });
    await expect(pending).resolves.toBe(true);
  });
});

describe('useConfirmDialog', () => {
  it('passes the options to the dialog and resolves true on confirm', async () => {
    const { result } = renderHook(() => useConfirmDialog());
    expect(result.current.dialogProps).toMatchObject({ isOpen: false, title: '', message: '', variant: 'default' });
    let pending!: Promise<boolean>;
    act(() => {
      pending = result.current.confirm({ title: 'Delete', message: 'Really?', confirmText: 'Yes', variant: 'destructive' });
    });
    expect(result.current.dialogProps).toMatchObject({
      isOpen: true, title: 'Delete', message: 'Really?', confirmText: 'Yes', cancelText: undefined, variant: 'destructive',
    });
    act(() => { result.current.dialogProps.onConfirm(); result.current.dialogProps.onClose(); });
    await expect(pending).resolves.toBe(true);
    expect(result.current.dialogProps).toMatchObject({ isOpen: false, title: '', message: '', variant: 'default' });
  });

  it('resolves false when closed', async () => {
    const { result } = renderHook(() => useConfirmDialog());
    let pending!: Promise<boolean>;
    act(() => { pending = result.current.confirm({ title: 'Delete', message: 'Really?' }); });
    expect(result.current.dialogProps.variant).toBe('default');
    act(() => { result.current.dialogProps.onClose(); });
    await expect(pending).resolves.toBe(false);
  });
});

describe('usePromptDialog', () => {
  it('passes the options to the dialog and resolves with the value', async () => {
    const { result } = renderHook(() => usePromptDialog());
    expect(result.current.dialogProps).toMatchObject({ isOpen: false, title: '', defaultValue: '' });
    let pending!: Promise<string | null>;
    act(() => { pending = result.current.prompt({ title: 'Rename', placeholder: 'Name', defaultValue: 'a.txt' }); });
    expect(result.current.dialogProps).toMatchObject({
      isOpen: true, title: 'Rename', placeholder: 'Name', defaultValue: 'a.txt', message: undefined,
    });
    act(() => { result.current.dialogProps.onSubmit('b.txt'); result.current.dialogProps.onClose(); });
    await expect(pending).resolves.toBe('b.txt');
  });

  it('resolves null when closed and defaults the value to empty', async () => {
    const { result } = renderHook(() => usePromptDialog());
    let pending!: Promise<string | null>;
    act(() => { pending = result.current.prompt({ title: 'Rename' }); });
    expect(result.current.dialogProps.defaultValue).toBe('');
    act(() => { result.current.dialogProps.onClose(); });
    await expect(pending).resolves.toBeNull();
  });
});
