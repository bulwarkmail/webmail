import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { runDesktopCommand } from '@/lib/desktop/commands';
import { EmailComposer } from '../email-composer';

// Writing offline. The title row says "Offline" next to Send. With "Keep mail on
// this device" on, Send puts the message in the outbox as before. Without it
// nothing can keep the message safely for later: Send says so, keeps the
// text, and points at the setting. It used to fail with "Failed to send".

const offline = vi.hoisted(() => ({ active: false, allowed: true }));
vi.mock('@/lib/offline/availability', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  keptCopyUsable: () => offline.active,
  offlineAllowed: () => offline.allowed,
}));

vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: () => React.createElement('div', { 'data-testid': 'rich-text-editor' }),
}));

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/ui/avatar', () => ({ Avatar: () => null }));
vi.mock('@/components/identity/sub-address-helper', () => ({ SubAddressHelper: () => null }));
vi.mock('@/components/templates/template-picker', () => ({ TemplatePicker: () => null }));
vi.mock('@/components/templates/template-form', () => ({ TemplateForm: () => null }));
vi.mock('@/components/files/file-preview-modal', () => ({ FilePreviewModal: () => null }));
vi.mock('@/hooks/use-focus-trap', () => ({
  useFocusTrap: () => ({ current: null }),
}));
vi.mock('@/hooks/use-pro-multi-account-identities', async () => (await import('./helpers/composer-mocks')).oneLogin());
vi.mock('@/stores/auth-store', async () => (await import('./helpers/composer-mocks')).authStore());
vi.mock('@/stores/identity-store', async () => (await import('./helpers/composer-mocks')).identityStore());
vi.mock('@/stores/account-store', async () => (await import('./helpers/composer-mocks')).accountStore());
vi.mock('@/stores/email-store', async () => (await import('./helpers/composer-mocks')).emailStore());
vi.mock('@/stores/settings-store', async () => (await import('./helpers/composer-mocks')).settingsStore());
vi.mock('@/stores/contact-store', async () => (await import('./helpers/composer-mocks')).contactStore());
vi.mock('@/stores/template-store', async () => (await import('./helpers/composer-mocks')).templateStore());

vi.mock('@/stores/toast-store', () => ({
  toast: { info: () => {}, error: () => {}, success: () => {}, warning: () => {} },
}));

vi.mock('@/lib/plugin-hooks', async () => (await import('./helpers/composer-mocks')).pluginHooks());
vi.mock('@/lib/email-sanitization', async () => (await import('./helpers/composer-mocks')).noSanitizing());

vi.mock('@/lib/email-threading', () => ({
  computeReplyThreadingHeaders: () => ({ inReplyTo: [], references: [] }),
}));
vi.mock('@/lib/signature-utils', async (original) => (await import('./helpers/composer-mocks')).noTextSignature(await original()));
vi.mock('@/lib/sub-addressing', () => ({ generateSubAddress: () => '' }));
vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));
vi.mock('@/components/email/quoted-html', async () => (await import('./helpers/composer-mocks')).noQuotedHtml());
vi.mock('@/lib/template-utils', () => ({ substitutePlaceholders: (s: string) => s }));

const DATA = {
  to: 'bob@example.com',
  cc: '',
  bcc: '',
  subject: 'Lunch',
  body: '<p>Hello there</p>',
  showCc: false,
  showBcc: false,
  selectedIdentityId: 'id-me',
  subAddressTag: '',
  mode: 'compose' as const,
  draftId: null,
};

let online = true;
beforeEach(() => {
  online = true;
  offline.active = false;
  offline.allowed = true;
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
});
afterEach(() => {
  online = true;
});

function goOffline() {
  online = false;
  act(() => { window.dispatchEvent(new Event('offline')); });
}
function goOnline() {
  online = true;
  act(() => { window.dispatchEvent(new Event('online')); });
}

const header = () => document.querySelector<HTMLElement>('[data-composer-header]')!;

describe('the composer while offline', () => {
  it('says "Offline" next to Send, and stops once the network is back', () => {
    render(<EmailComposer initialData={DATA} ownWindow={{}} />);
    expect(screen.queryByTestId('composer-offline')).toBeNull();
    goOffline();
    const label = screen.getByTestId('composer-offline');
    expect(header()).toContainElement(label);
    expect(label.textContent).toContain('offline');
    expect(label.textContent).toContain('offline_hint');
    goOnline();
    expect(screen.queryByTestId('composer-offline')).toBeNull();
  });

  it('without offline mode, Send keeps the message and says why, with the way to the setting', async () => {
    const onSend = vi.fn();
    render(<EmailComposer initialData={DATA} ownWindow={{}} onSend={onSend} />);
    goOffline();
    fireEvent.click(screen.getByTestId('composer-send'));
    const notice = await screen.findByTestId('composer-offline-notice');
    expect(notice.textContent).toContain('offline_send_unsaved');
    const link = screen.getByRole('link', { name: 'settings.keep_label' });
    expect(link.getAttribute('href')).toMatch(/\/settings\/backup\/offline$/);
    expect(link).toHaveAttribute('target', '_blank');
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByTestId('email-composer')).toBeInTheDocument();

    goOnline();
    expect(screen.queryByTestId('composer-offline-notice')).toBeNull();
  });

  it('says the message is in Drafts only when the server has it', async () => {
    render(<EmailComposer initialData={{ ...DATA, draftId: 'd1' }} ownWindow={{}} onSend={vi.fn()} />);
    goOffline();
    fireEvent.click(screen.getByTestId('composer-send'));
    expect((await screen.findByTestId('composer-offline-notice')).textContent).toContain('offline_send_saved');
  });

  it('Ctrl+Enter takes the same way', async () => {
    const onSend = vi.fn();
    render(<EmailComposer initialData={DATA} ownWindow={{}} onSend={onSend} />);
    goOffline();
    fireEvent.keyDown(screen.getByTestId('composer-send'), { key: 'Enter', ctrlKey: true });
    await screen.findByTestId('composer-offline-notice');
    expect(onSend).not.toHaveBeenCalled();
  });

  it('Send in the desktop app\'s Message menu takes the same way', async () => {
    window.bulwarkDesktop = { version: 1, platform: 'win32', menu: { setState: () => {}, onCommand: () => () => {} } } as never;
    const onSend = vi.fn();
    const view = render(<EmailComposer initialData={DATA} ownWindow={{}} onSend={onSend} />);
    goOffline();
    act(() => { expect(runDesktopCommand('compose.send')).toBe(true); });
    await screen.findByTestId('composer-offline-notice');
    expect(onSend).not.toHaveBeenCalled();
    view.unmount();
    window.bulwarkDesktop = undefined;
  });

  it('leaves out the link where this device may not keep mail', async () => {
    offline.allowed = false;
    render(<EmailComposer initialData={DATA} ownWindow={{}} onSend={vi.fn()} />);
    goOffline();
    fireEvent.click(screen.getByTestId('composer-send'));
    await screen.findByTestId('composer-offline-notice');
    expect(screen.queryByRole('link', { name: 'settings.keep_label' })).toBeNull();
  });

  it('with offline mode on, Send goes ahead: the outbox keeps it until the network is back', async () => {
    offline.active = true;
    const onSend = vi.fn();
    render(<EmailComposer initialData={DATA} ownWindow={{}} onSend={onSend} />);
    goOffline();
    expect(screen.getByTestId('composer-offline').textContent).toContain('offline_hint_outbox');
    fireEvent.click(screen.getByTestId('composer-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalled());
    expect(screen.queryByTestId('composer-offline-notice')).toBeNull();
  });
});
