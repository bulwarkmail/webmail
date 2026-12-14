import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DirectorySigningNotice, type DirectorySigning } from '../directory-signing-notice';

afterEach(() => vi.unstubAllGlobals());

const ed25519Only: DirectorySigning = { scheme: 'ed25519', official: false, requirePostQuantum: false, setting: 'auto', settingSource: 'default' };

describe('the directory signing notice on the marketplace page', () => {
  it('shows only for a self-hosted directory that signs with Ed25519 only', () => {
    for (const signing of [
      { ...ed25519Only, official: true },
      { ...ed25519Only, scheme: 'hybrid' as const },
      { ...ed25519Only, scheme: 'none' as const },
      null,
    ]) {
      const { container, unmount } = render(<DirectorySigningNotice signing={signing} onChanged={() => {}} />);
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
    render(<DirectorySigningNotice signing={ed25519Only} onChanged={() => {}} />);
    expect(screen.getByTestId('directory-signing-notice')).toHaveTextContent('signs with Ed25519 only');
    expect(screen.getByText(/Turns on by itself on 1 January 2030/)).toBeInTheDocument();
  });

  it('says installs are refused while the setting is on, and saves a change to it', async () => {
    const calls: RequestInit[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
      calls.push(init ?? {});
      return Response.json({});
    }));
    const onChanged = vi.fn();
    const { rerender } = render(<DirectorySigningNotice signing={ed25519Only} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Require post-quantum signatures' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(calls[0].method).toBe('PATCH');
    expect(JSON.parse(String(calls[0].body))).toEqual({ extensionDirectoryRequirePostQuantum: 'on' });

    rerender(<DirectorySigningNotice signing={{ ...ed25519Only, requirePostQuantum: true, setting: 'on', settingSource: 'admin' }} onChanged={onChanged} />);
    expect(screen.getByTestId('directory-signing-notice')).toHaveTextContent('nothing from it installs');
    expect(screen.getByRole('switch', { name: 'Require post-quantum signatures' })).toHaveAttribute('aria-checked', 'true');
  });
});
