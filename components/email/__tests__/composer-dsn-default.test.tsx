import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { EmailComposer } from '../email-composer';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';

// #1883: "Request delivery notifications by default" ticks Delivery
// notification in a new composer, and only where the sending account's
// server takes DSN; elsewhere no NOTIFY goes out.

vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: () => React.createElement('div', { 'data-testid': 'rich-text-editor' }),
}));

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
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
vi.mock('@/stores/settings-store', async () => (await import('./helpers/composer-mocks')).settingsStore({ requestDsnDefault: false }));
vi.mock('@/stores/contact-store', async () => (await import('./helpers/composer-mocks')).contactStore());
vi.mock('@/stores/template-store', async () => (await import('./helpers/composer-mocks')).templateStore());

vi.mock('@/stores/toast-store', () => ({
  toast: { info: () => {}, error: () => {}, success: () => {} },
}));

vi.mock('@/lib/plugin-hooks', async () => (await import('./helpers/composer-mocks')).pluginHooks());
vi.mock('@/lib/email-sanitization', async () => (await import('./helpers/composer-mocks')).noSanitizing());
vi.mock('@/lib/html-escape', async (original) => (await import('./helpers/composer-mocks')).noEscaping(await original()));

vi.mock('@/lib/email-threading', () => ({
  computeReplyThreadingHeaders: () => ({ inReplyTo: [], references: [] }),
}));
vi.mock('@/lib/signature-utils', async (original) => (await import('./helpers/composer-mocks')).noTextSignature(await original()));
vi.mock('@/lib/sub-addressing', () => ({ generateSubAddress: () => '' }));
vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));
vi.mock('@/components/email/quoted-html', async () => (await import('./helpers/composer-mocks')).noQuotedHtml());
vi.mock('@/lib/template-utils', () => ({ substitutePlaceholders: (s: string) => s }));

const DRAFT = {
  to: 'bob@example.com',
  cc: '',
  bcc: '',
  subject: 'Plans',
  body: '<p>Hello</p>',
  showCc: false,
  showBcc: false,
  selectedIdentityId: 'id-me',
  subAddressTag: '',
  mode: 'compose' as const,
  draftId: null,
};

const sendButton = () => screen.getAllByTestId('composer-send')[0] as HTMLButtonElement;

async function send(onSend: ReturnType<typeof vi.fn>) {
  fireEvent.click(sendButton());
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  return onSend.mock.calls[0][0] as { requestDsn?: boolean; requireTls?: boolean };
}

function mockClient(offered: boolean, extension = 'DSN') {
  useAuthStore.setState({
    client: {
      hasDelayedSend: () => false,
      getMaxDelayedSend: () => 0,
      supportsSubmissionExtension: (name: string) => offered && name === extension,
    } as never,
    activeAccountId: 'acct-A' as never,
  });
}

const dsnToggle = () => {
  fireEvent.click(screen.getByTestId('composer-options-menu'));
  return screen.queryByTestId('composer-dsn-toggle');
};

describe('delivery notification default (#1883)', () => {
  afterEach(() => {
    useAuthStore.setState({ client: null, activeAccountId: null });
    useSettingsStore.setState({ requestDsnDefault: false } as never);
    vi.clearAllMocks();
  });

  it('ticks Delivery notification and sends it when the setting is on', async () => {
    mockClient(true);
    useSettingsStore.setState({ requestDsnDefault: true } as never);
    const onSend = vi.fn();
    render(<EmailComposer initialData={DRAFT} onSend={onSend} />);
    expect(dsnToggle()).toHaveAttribute('aria-checked', 'true');
    expect((await send(onSend)).requestDsn).toBe(true);
  });

  it('leaves it off when the setting is off', async () => {
    mockClient(true);
    const onSend = vi.fn();
    render(<EmailComposer initialData={DRAFT} onSend={onSend} />);
    expect(dsnToggle()).toHaveAttribute('aria-checked', 'false');
    expect((await send(onSend)).requestDsn).toBeUndefined();
  });

  it('can still be unticked for one message', async () => {
    mockClient(true);
    useSettingsStore.setState({ requestDsnDefault: true } as never);
    const onSend = vi.fn();
    render(<EmailComposer initialData={DRAFT} onSend={onSend} />);
    fireEvent.click(dsnToggle()!);
    expect((await send(onSend)).requestDsn).toBeUndefined();
  });

  it('sends no DSN request to a server that does not offer DSN', async () => {
    mockClient(false);
    useSettingsStore.setState({ requestDsnDefault: true } as never);
    const onSend = vi.fn();
    render(<EmailComposer initialData={DRAFT} onSend={onSend} />);
    expect(dsnToggle()).toBeNull();
    expect((await send(onSend)).requestDsn).toBeUndefined();
  });

  it('keeps what a re-opened draft had over the default', async () => {
    mockClient(true);
    useSettingsStore.setState({ requestDsnDefault: true } as never);
    const onSend = vi.fn();
    render(<EmailComposer initialData={{ ...DRAFT, requestDsn: false }} onSend={onSend} />);
    expect((await send(onSend)).requestDsn).toBeUndefined();
  });
});

describe('secure delivery default (#2265)', () => {
  const tlsToggle = () => {
    fireEvent.click(screen.getByTestId('composer-options-menu'));
    return screen.queryByTestId('composer-require-tls-toggle');
  };
  afterEach(() => {
    useAuthStore.setState({ client: null, activeAccountId: null });
    useSettingsStore.setState({ requireTlsDefault: false } as never);
    vi.clearAllMocks();
  });

  it('requires it for a message when the setting is on, and can be switched off and on again for one', async () => {
    mockClient(true, 'REQUIRETLS');
    useSettingsStore.setState({ requireTlsDefault: true } as never);
    const onSend = vi.fn();
    render(<EmailComposer initialData={DRAFT} onSend={onSend} />);
    const toggle = tlsToggle()!;
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);
    // Still there to switch back on, also without the Advanced switch.
    expect(screen.getByTestId('composer-require-tls-toggle')).toHaveAttribute('aria-checked', 'false');
    expect((await send(onSend)).requireTls).toBeUndefined();
  });

  it('sends with it, untouched', async () => {
    mockClient(true, 'REQUIRETLS');
    useSettingsStore.setState({ requireTlsDefault: true } as never);
    const onSend = vi.fn();
    render(<EmailComposer initialData={DRAFT} onSend={onSend} />);
    expect((await send(onSend)).requireTls).toBe(true);
  });

  it('asks nothing of a server that does not offer it', async () => {
    mockClient(false, 'REQUIRETLS');
    useSettingsStore.setState({ requireTlsDefault: true } as never);
    const onSend = vi.fn();
    render(<EmailComposer initialData={DRAFT} onSend={onSend} />);
    expect(tlsToggle()).toBeNull();
    expect((await send(onSend)).requireTls).toBeUndefined();
  });

  it('keeps what was switched for a message over the default', async () => {
    mockClient(true, 'REQUIRETLS');
    useSettingsStore.setState({ requireTlsDefault: true } as never);
    const onSend = vi.fn();
    render(<EmailComposer initialData={{ ...DRAFT, requireTls: false }} onSend={onSend} />);
    expect((await send(onSend)).requireTls).toBeUndefined();
  });
});
