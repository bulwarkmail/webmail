import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DirectorySigningNotice, type DirectorySigning } from '../directory-signing-notice';

// Admin texts come from the catalog (admin.*): render them in English.
vi.mock('next-intl', async () => {
  const { createTranslator } = await import('use-intl/core');
  const messages = (await import('@/locales/en/common.json')).default;
  return {
    useTranslations: (namespace?: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }),
    useLocale: () => 'en',
    useFormatter: () => ({ dateTime: (d: Date | string) => String(d), relativeTime: (d: Date | string) => String(d), number: (n: number) => String(n) }),
  };
});

afterEach(() => vi.unstubAllGlobals());

const ed25519Only: DirectorySigning = { scheme: 'ed25519', official: false, requirePostQuantum: false, setting: 'auto', settingSource: 'default', settingError: null, refusal: null };
const notice = () => screen.getByTestId('directory-signing-notice');

describe('the directory signing notice on the marketplace page', () => {
  it('stays away for the official directory and a directory with a post-quantum root', () => {
    for (const signing of [{ ...ed25519Only, official: true }, { ...ed25519Only, official: true, scheme: 'none' as const }, { ...ed25519Only, scheme: 'hybrid' as const }, null]) {
      const { container, unmount } = render(<DirectorySigningNotice signing={signing} onChanged={() => {}} />);
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });

  it('shows for a self-hosted directory that signs with Ed25519 only', () => {
    render(<DirectorySigningNotice signing={ed25519Only} onChanged={() => {}} />);
    expect(notice()).toHaveTextContent('signs with Ed25519 only');
    expect(screen.getByText(/Turns on by itself on 1 January 2030/)).toBeInTheDocument();
  });

  it('shows for a self-hosted directory without root keys that nothing is checked, or that nothing installs', () => {
    const { rerender } = render(<DirectorySigningNotice signing={{ ...ed25519Only, scheme: 'none' }} onChanged={() => {}} />);
    expect(notice()).toHaveTextContent('Nothing from this directory is checked: it has no root key');
    expect(notice()).toHaveTextContent('EXTENSION_DIRECTORY_ROOT_KEYS');
    expect(screen.getByRole('switch', { name: 'Require post-quantum signatures' })).toBeInTheDocument();
    rerender(<DirectorySigningNotice signing={{ ...ed25519Only, scheme: 'none', requirePostQuantum: true, refusal: 'post-quantum signatures are required' }} onChanged={() => {}} />);
    expect(notice()).toHaveTextContent('Nothing from this directory installs: post-quantum signatures are required, and it has no root key');
  });

  it('shows root keys that can\'t be read and a setting that is none of auto, on or off, also for the official directory', () => {
    render(<DirectorySigningNotice
      signing={{ ...ed25519Only, official: true, scheme: 'none', refusal: "the configured root keys (EXTENSION_DIRECTORY_ROOT_KEYS) can't be read: abcd looks like hex", settingError: 'EXTENSION_DIRECTORY_REQUIRE_POST_QUANTUM is "yes", which is none of auto, on or off' }}
      onChanged={() => {}}
    />);
    expect(notice()).toHaveTextContent("Nothing from this directory installs: the configured root keys (EXTENSION_DIRECTORY_ROOT_KEYS) can't be read: abcd looks like hex.");
    expect(notice()).toHaveTextContent('EXTENSION_DIRECTORY_REQUIRE_POST_QUANTUM is "yes", which is none of auto, on or off.');
    expect(screen.queryByRole('switch')).toBeNull();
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

    rerender(<DirectorySigningNotice signing={{ ...ed25519Only, requirePostQuantum: true, setting: 'on', settingSource: 'admin', refusal: 'the directory signs with Ed25519 only' }} onChanged={onChanged} />);
    expect(notice()).toHaveTextContent('nothing from it installs');
    expect(screen.getByRole('switch', { name: 'Require post-quantum signatures' })).toHaveAttribute('aria-checked', 'true');
  });
});
