import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The admin sign-in page offers what can open the dashboard: the admin
// password, and "Sign in with SSO", which signs in to the webmail through
// the identity provider and comes back to the admin page that was asked for.

vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Webmail' }) }));
vi.mock('@/hooks/use-document-title', () => ({ useDocumentTitle: () => {} }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
// Admin texts come from the catalog (admin.*): render them in English. The
// locale stays German for the address the SSO sign-in goes to.
vi.mock('next-intl', async () => {
  const { createTranslator } = await import('use-intl/core');
  const messages = (await import('@/locales/en/common.json')).default;
  return {
    useTranslations: (namespace?: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }),
    useLocale: () => 'de',
    useFormatter: () => ({ dateTime: (d: Date | string) => String(d), relativeTime: (d: Date | string) => String(d), number: (n: number) => String(n) }),
  };
});
const slots = vi.hoisted(() => ({ current: [] as number[] }));
vi.mock('@/lib/auth/active-account-slot', () => ({ getAccountSlotsActiveFirst: () => slots.current }));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(),
  getPathPrefix: () => '/webmail',
  withBasePath: (href: string) => (href ? `/webmail${href}` : href),
}));

const { AdminLoginForm } = await import('../login/_login-form');

const assign = vi.fn();
const original = window.location;

function visit(search: string) {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...original, search, assign },
  });
}

beforeEach(() => {
  assign.mockReset();
  slots.current = [];
  sessionStorage.clear();
  visit('');
});
afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: original });
});

describe('admin sign-in page', () => {
  it('shows only the password form when no provider sign-in is offered', () => {
    render(<AdminLoginForm passwordLogin sso={false} />);
    expect(screen.getByLabelText('Password')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sign in with SSO' })).toBeNull();
  });

  it('puts the SSO button first and keeps the password as the second way in', () => {
    render(<AdminLoginForm passwordLogin sso />);
    const buttons = screen.getAllByRole('button').map((b) => b.textContent);
    expect(buttons).toEqual(['Sign in with SSO', 'Sign in with the password']);
    expect(screen.getByLabelText('Admin password')).toBeTruthy();
  });

  it('has no password field once the admin password is turned off', () => {
    render(<AdminLoginForm passwordLogin={false} sso />);
    expect(screen.getByRole('button', { name: 'Sign in with SSO' })).toBeTruthy();
    expect(document.querySelector('input[type="password"]')).toBeNull();
  });

  it('points to the webmail when nothing can sign in here', () => {
    render(<AdminLoginForm passwordLogin={false} sso={false} />);
    expect(screen.getByRole('link', { name: 'Open the webmail' }).getAttribute('href')).toBe('/webmail/');
    expect(document.querySelector('input[type="password"]')).toBeNull();
  });

  it('starts the provider sign-in on the login page and parks the admin page to come back to', () => {
    visit('?next=%2Fadmin%2Fplugins');
    render(<AdminLoginForm passwordLogin sso />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with SSO' }));
    expect(sessionStorage.getItem('redirect_after_login')).toBe('/webmail/admin/plugins');
    expect(assign).toHaveBeenCalledWith('/webmail/de/login?sso=1');
  });

  it('comes back to the overview when the page asked for is not an admin path', () => {
    visit('?next=https%3A%2F%2Fevil.example.net%2Fadmin');
    render(<AdminLoginForm passwordLogin sso />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with SSO' }));
    expect(sessionStorage.getItem('redirect_after_login')).toBe('/webmail/admin');
  });

  it('adds the account next to one that is signed in already', () => {
    slots.current = [0];
    render(<AdminLoginForm passwordLogin sso />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with SSO' }));
    expect(assign).toHaveBeenCalledWith('/webmail/de/login?sso=1&mode=add-account');
  });

  it('says so when the account that signed in is no admin', () => {
    render(<AdminLoginForm passwordLogin sso denied />);
    expect(screen.getByRole('alert').textContent).toBe('The account you signed in with has no access to the admin dashboard.');
  });

  it('says nothing on a plain visit', () => {
    render(<AdminLoginForm passwordLogin sso />);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
