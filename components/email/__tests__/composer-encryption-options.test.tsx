import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import React from 'react';
import { EmailComposer } from '../email-composer';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { usePolicyStore } from '@/stores/policy-store';
import { emailHooks } from '@/lib/plugin-hooks';

// "Require encrypted delivery" read like encryption but only asks the servers
// for TLS on the way. It is now named for what it does and is an advanced
// option, and without a crypto plugin an "Encrypt…" item says where to get one.

// ─── Heavy component mocks (mirrors composer-close-guard.test.tsx) ──────────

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

const push = vi.fn();
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push, back: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/en',
}));

// ─── Store mocks ──────────────────────────────────────────────────────────────

vi.mock('@/stores/auth-store', async () => (await import('./helpers/composer-mocks')).authStore());
vi.mock('@/stores/identity-store', async () => (await import('./helpers/composer-mocks')).identityStore());
vi.mock('@/stores/account-store', async () => (await import('./helpers/composer-mocks')).accountStore());
vi.mock('@/stores/email-store', async () => (await import('./helpers/composer-mocks')).emailStore());
vi.mock('@/stores/settings-store', async () => (await import('./helpers/composer-mocks')).settingsStore({ showAdvancedSettings: false }));
vi.mock('@/stores/contact-store', async () => (await import('./helpers/composer-mocks')).contactStore());
vi.mock('@/stores/template-store', async () => (await import('./helpers/composer-mocks')).templateStore());

// ─── Misc dependency mocks ────────────────────────────────────────────────────

vi.mock('@/stores/toast-store', () => ({
  toast: { info: () => {}, error: () => {}, success: () => {} },
}));

vi.mock('@/lib/plugin-hooks', async () => (await import('./helpers/composer-mocks')).pluginHooks({ emailHooks: { onComposeSend: { size: 0, takeOver: async () => 'default' } } }));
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

// ─── Tests ────────────────────────────────────────────────────────────────────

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

const openOptions = () => fireEvent.click(screen.getByTestId('composer-options-menu'));
const setComposeSendHandlers = (size: number) => {
  (emailHooks.onComposeSend as unknown as { size: number }).size = size;
};

describe('composer encryption options', () => {
  beforeEach(() => {
    useAuthStore.setState({
      client: { supportsSubmissionExtension: (name: string) => name === 'REQUIRETLS', hasDelayedSend: () => false, getMaxDelayedSend: () => 0 } as never,
    });
    usePolicyStore.setState({ demoFeatureOverrides: { pluginsEnabled: true } } as never);
    setComposeSendHandlers(0);
  });
  afterEach(() => {
    useAuthStore.setState({ client: null });
    useSettingsStore.setState({ showAdvancedSettings: false } as never);
    usePolicyStore.setState({ demoFeatureOverrides: {} } as never);
    vi.clearAllMocks();
  });

  it('names the TLS option for what it does and keeps it to advanced settings', () => {
    const { unmount } = render(<EmailComposer initialData={DRAFT} />);
    openOptions();
    expect(screen.queryByTestId('composer-require-tls-toggle')).toBeNull();
    unmount();

    useSettingsStore.setState({ showAdvancedSettings: true } as never);
    render(<EmailComposer initialData={DRAFT} />);
    openOptions();
    const item = screen.getByTestId('composer-require-tls-toggle');
    expect(item).toHaveTextContent('require_tls');
    expect(item).toHaveTextContent('require_tls_hint');
    expect(item).not.toHaveTextContent('option_require_tls');
  });

  it('keeps a ticked TLS option visible so it can be unticked', () => {
    render(<EmailComposer initialData={{ ...DRAFT, requireTls: true }} />);
    openOptions();
    expect(screen.getByTestId('composer-require-tls-toggle')).toHaveAttribute('aria-checked', 'true');
  });

  it('offers "Encrypt…" without a crypto plugin, opening the add-ons', () => {
    render(<EmailComposer initialData={DRAFT} />);
    openOptions();
    const item = screen.getByTestId('composer-encrypt-setup');
    expect(item).toHaveTextContent('encrypt');
    expect(item).toHaveTextContent('encrypt_hint');
    fireEvent.click(item);
    expect(push).toHaveBeenCalledWith('/settings/addons');
  });

  it('leaves "Encrypt…" out once a crypto plugin takes over sending', () => {
    setComposeSendHandlers(1);
    render(<EmailComposer initialData={DRAFT} />);
    openOptions();
    expect(screen.queryByTestId('composer-encrypt-setup')).toBeNull();
  });

  it('leaves "Encrypt…" out where add-ons are switched off', () => {
    usePolicyStore.setState({ demoFeatureOverrides: { pluginsEnabled: false } } as never);
    render(<EmailComposer initialData={DRAFT} />);
    openOptions();
    expect(screen.queryByTestId('composer-encrypt-setup')).toBeNull();
  });
});
