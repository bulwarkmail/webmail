import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { EmailComposer } from '../email-composer';
import { usePolicyStore } from '@/stores/policy-store';

// ─── Heavy component mocks (mirrors composer-reopened-draft-signature.test.tsx) ─

vi.mock('@/components/email/rich-text-editor', () => ({
  RichTextEditor: () => React.createElement('div', { 'data-testid': 'rich-text-editor' }),
}));

vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/identity/sub-address-helper', () => ({
  SubAddressHelper: ({ open, hideTrigger }: { open?: boolean; hideTrigger?: boolean }) =>
    open ? <div role="dialog">sub-address popover</div> : hideTrigger ? null : <button type="button">sub-address button</button>,
}));
vi.mock('@/components/templates/template-picker', () => ({ TemplatePicker: () => null }));
vi.mock('@/components/templates/template-form', () => ({ TemplateForm: () => null }));
vi.mock('@/components/files/file-preview-modal', () => ({ FilePreviewModal: () => null }));
vi.mock('@/hooks/use-focus-trap', () => ({
  useFocusTrap: () => ({ current: null }),
}));
vi.mock('@/hooks/use-pro-multi-account-identities', async () => (await import('./helpers/composer-mocks')).oneLogin());

// ─── Store mocks ──────────────────────────────────────────────────────────────

vi.mock('@/stores/auth-store', async () => (await import('./helpers/composer-mocks')).authStore());

vi.mock('@/stores/identity-store', async () => (await import('./helpers/composer-mocks')).identityStore({
  identities: [
    { id: 'id-me', email: 'me@example.com', name: 'Me' },
    { id: 'id-sales', email: 'sales@example.com', name: 'Sales' },
  ],
}));

vi.mock('@/stores/account-store', async () => (await import('./helpers/composer-mocks')).accountStore());
vi.mock('@/stores/email-store', async () => (await import('./helpers/composer-mocks')).emailStore());

vi.mock('@/stores/settings-store', async () => (await import('./helpers/composer-mocks')).settingsStore({
  // The default position: replies/forwards get the signature appended at
  // send time rather than embedded above the quote.
  signaturePosition: 'below_quote',
  signatureNewMailEnabled: true,
  signatureReplyForwardEnabled: true,
  signatureSeparatorEnabled: true,
}));

vi.mock('@/stores/contact-store', async () => (await import('./helpers/composer-mocks')).contactStore());
vi.mock('@/stores/template-store', async () => (await import('./helpers/composer-mocks')).templateStore());

// ─── Misc dependency mocks ────────────────────────────────────────────────────

vi.mock('@/stores/toast-store', () => ({
  toast: { info: () => {}, error: () => {}, success: () => {} },
}));

const plugins = vi.hoisted(() => ({ asked: [] as string[], drafts: [] as string[][] }));
vi.mock('@/lib/plugin-hooks', async () => (await import('./helpers/composer-mocks')).pluginHooks({
  emailHooks: {
    onRecipientChipsChange: { transform: async (chips: Array<{ email: string }>) => { plugins.asked.push(...chips.map((chip) => chip.email)); return chips; } },
    onDraftChange: { emit: (draft: { to: string[] }) => { plugins.drafts.push(draft.to); } },
  },
}));
vi.mock('@/lib/email-sanitization', async () => (await import('./helpers/composer-mocks')).noSanitizing());
vi.mock('@/lib/html-escape', async (original) => (await import('./helpers/composer-mocks')).noEscaping(await original()));

vi.mock('@/lib/email-threading', () => ({
  computeReplyThreadingHeaders: () => ({ inReplyTo: [], references: [] }),
}));
vi.mock('@/lib/sub-addressing', () => ({ generateSubAddress: () => '' }));
vi.mock('@/lib/debug', () => ({ debug: { log: () => {}, warn: () => {}, error: () => {} } }));
vi.mock('@/components/email/quoted-html', async () => (await import('./helpers/composer-mocks')).noQuotedHtml());
vi.mock('@/lib/template-utils', () => ({ substitutePlaceholders: (s: string) => s }));

// ─── Tests ────────────────────────────────────────────────────────────────────

// #1009: a From override only changed the header From. The envelope MAIL FROM
// (the Return-Path recipients see) stayed the identity's address.

const DRAFT = {
  to: 'bob@example.com',
  cc: '',
  bcc: '',
  subject: 'Hello',
  body: '<p>Hi</p>',
  showCc: false,
  showBcc: false,
  selectedIdentityId: 'id-me',
  subAddressTag: '',
  mode: 'compose' as const,
  draftId: null,
  fromOverrideEnabled: true,
  fromOverrideName: 'Shop',
};

const NOTICE = 'from_override.envelope_notice';

async function send(onSend: ReturnType<typeof vi.fn>) {
  fireEvent.click(screen.getAllByTestId('composer-send')[0]);
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  return onSend.mock.calls[0][0] as { fromEmail?: string; fromName?: string; identityId?: string; envelopeMailFrom?: string };
}

describe('composer From override envelope (#1009)', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('asks for the override address as the envelope MAIL FROM', async () => {
    const onSend = vi.fn();
    render(<EmailComposer initialData={{ ...DRAFT, fromOverrideEmail: 'shop@example.com' }} onSend={onSend} />);

    const sent = await send(onSend);
    expect(sent).toMatchObject({
      fromEmail: 'shop@example.com',
      fromName: 'Shop',
      identityId: 'id-me',
      envelopeMailFrom: 'shop@example.com',
    });
  });

  it('sends a From on an international domain in ASCII form, and none that is another than it reads', async () => {
    const onSend = vi.fn();
    const { unmount } = render(<EmailComposer initialData={{ ...DRAFT, fromOverrideEmail: 'shop@exa\u00admple.com' }} onSend={onSend} />);
    fireEvent.click(screen.getAllByTestId('composer-send')[0]);
    await new Promise((r) => setTimeout(r, 50));
    expect(onSend).not.toHaveBeenCalled();
    unmount();
    render(<EmailComposer initialData={{ ...DRAFT, fromOverrideEmail: 'shop@bücher.de' }} onSend={onSend} />);
    expect(await send(onSend)).toMatchObject({ fromEmail: 'shop@xn--bcher-kva.de', envelopeMailFrom: 'shop@xn--bcher-kva.de' });
  });

  it("warns that the server may use the identity's address instead", () => {
    render(<EmailComposer initialData={{ ...DRAFT, fromOverrideEmail: 'shop@example.com' }} />);
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
  });

  it('does not warn when an identity owns the override address', () => {
    render(<EmailComposer initialData={{ ...DRAFT, fromOverrideEmail: 'Sales@Example.com' }} />);
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
  });

  it('sends no envelope request without an override', async () => {
    const onSend = vi.fn();
    render(<EmailComposer initialData={{ ...DRAFT, fromOverrideEnabled: false }} onSend={onSend} />);
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();

    const sent = await send(onSend);
    expect(sent.fromEmail).toBe('me@example.com');
    expect(sent.envelopeMailFrom).toBeUndefined();
  });

  describe('with custom From switched off by the admin', () => {
    const setCustomFrom = (on: boolean) => usePolicyStore.setState((state) => ({
      policy: { ...state.policy, features: { ...state.policy.features, customFromEnabled: on } },
    }));
    beforeEach(() => setCustomFrom(false));
    afterEach(() => setCustomFrom(true));

    it('sends a draft saved with a custom From from its identity', async () => {
      const onSend = vi.fn();
      render(<EmailComposer initialData={{ ...DRAFT, fromOverrideEmail: 'shop@example.com' }} onSend={onSend} />);
      expect(screen.queryByDisplayValue('shop@example.com')).not.toBeInTheDocument();

      const sent = await send(onSend);
      expect(sent.fromEmail).toBe('me@example.com');
      expect(sent.envelopeMailFrom).toBeUndefined();
    });

    it('offers no Edit sender', () => {
      render(<EmailComposer />);
      expect(screen.queryByRole('option', { name: 'from_edit_sender' })).not.toBeInTheDocument();
    });

    // Control: the entry is there with the gate on, so the test above is not
    // passing on a renamed label.
    it('offers Edit sender with the gate on', () => {
      setCustomFrom(true);
      render(<EmailComposer />);
      expect(screen.getByRole('option', { name: 'from_edit_sender' })).toBeInTheDocument();
    });
  });
});

// compose-20: the rare sender options live at the end of the From list, not
// as buttons on every message.
describe('the From list', () => {
  const from = () => screen.getByTestId('composer-from') as HTMLSelectElement;

  it('has no sub-address or Override button in the row', () => {
    render(<EmailComposer />);
    expect(screen.queryByText('sub-address button')).not.toBeInTheDocument();
    expect(screen.queryByText('from_override.toggle_off')).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'from_sub_address' })).toBeInTheDocument();
  });

  it('opens the sub-address popover from the list and keeps the identity', () => {
    render(<EmailComposer />);
    const before = from().value;
    fireEvent.change(from(), { target: { value: '__sub_address' } });
    expect(screen.getByRole('dialog')).toHaveTextContent('sub-address popover');
    expect(from().value).toBe(before);
  });

  it('turns From into fields to edit from the list, with a way back', () => {
    render(<EmailComposer />);
    fireEvent.change(from(), { target: { value: '__edit_sender' } });
    expect(screen.getByLabelText('from_override.email_label')).toHaveValue('me@example.com');
    fireEvent.click(screen.getByText('from_override.toggle_on'));
    expect(screen.queryByLabelText('from_override.email_label')).not.toBeInTheDocument();
  });
});

it('hides sub-addressing and ignores a restored tag independently of custom From', async () => {
  const { policy } = usePolicyStore.getState();
  usePolicyStore.setState({ policy: { ...policy, features: { ...policy.features, subAddressingEnabled: false } } });
  try {
    const onSend = vi.fn();
    render(<EmailComposer initialData={{ ...DRAFT, fromOverrideEnabled: false, subAddressTag: 'shop' }} onSend={onSend} />);
    expect(screen.queryByRole('option', { name: 'from_sub_address' })).toBeNull();
    expect(screen.getByRole('option', { name: 'from_edit_sender' })).toBeInTheDocument();
    expect(screen.queryByTitle('remove_sub_address')).toBeNull();
    expect((await send(onSend)).fromEmail).toBe('me@example.com');
  } finally {
    usePolicyStore.setState({ policy });
  }
});

it('shows plugins a recipient on an international domain in the ASCII form it is sent in', async () => {
  plugins.asked.length = plugins.drafts.length = 0;
  const onSend = vi.fn();
  render(<EmailComposer initialData={{ ...DRAFT, fromOverrideEnabled: false, to: 'info@bücher.de' }} onSend={onSend} />);
  await waitFor(() => expect(plugins.asked).toEqual(['info@xn--bcher-kva.de']));
  expect(screen.getByText('info@bücher.de')).toBeInTheDocument();
  fireEvent.change(screen.getByTestId('composer-subject'), { target: { value: 'Hi' } });
  await waitFor(() => expect(plugins.drafts.at(-1)).toEqual(['info@xn--bcher-kva.de']), { timeout: 4000 });
});
