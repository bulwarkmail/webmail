import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/locales/en/common.json';
import { LOGIN_CHECK_EVENT, LOGIN_REFUSED_EVENT } from '@/lib/auth/login-news';
import { useToastStore } from '@/stores/toast-store';
import { RateLimitToastProvider } from '../rate-limit-toast-provider';

vi.unmock('next-intl');

const shown = () => useToastStore.getState().toasts.map(({ title, message }) => [title, message]);
const tell = (type: string, detail: unknown) => act(() => { window.dispatchEvent(new CustomEvent(type, { detail })); });

describe('what the app says about a refused password', () => {
  beforeEach(() => {
    useToastStore.setState({ toasts: [], waiting: [] });
    render(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={en as never}>
        <RateLimitToastProvider>{null}</RateLimitToastProvider>
      </NextIntlClientProvider>,
    );
  });

  it('names an open message that was lost with the login', () => {
    tell(LOGIN_REFUSED_EVENT, { account: 'alice@example.test', ended: true, draftsUnsaved: true });
    tell(LOGIN_REFUSED_EVENT, { account: 'bob@example.test', ended: false, draftsUnsaved: true });
    expect(shown()).toEqual([
      ['alice@example.test: Sign in again', 'The mail server no longer accepts the password. One or more open messages could not be saved as drafts.'],
      ['bob@example.test', 'One or more open messages could not be saved as drafts.'],
    ]);
  });

  it('offers the sign-in for as long as the login waits', () => {
    const signIn = vi.fn();
    const over = new AbortController();
    tell(LOGIN_CHECK_EVENT, { account: 'alice@example.test', signIn, until: over.signal });
    const [notice] = useToastStore.getState().toasts;
    expect(notice).toMatchObject({ title: 'alice@example.test', duration: 0, action: { label: 'Sign in again' } });
    notice.action?.onClick();
    expect(signIn).toHaveBeenCalledOnce();
    act(() => over.abort());
    expect(shown()).toEqual([]);
  });
});
