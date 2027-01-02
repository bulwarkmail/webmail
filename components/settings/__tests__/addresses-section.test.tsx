import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Identity } from '@/lib/jmap/types';
import { SignatureRefusedError } from '@/lib/jmap/signature-error';
import { DEFAULT_POLICY, type SettingsPolicy } from '@/lib/admin/types';
import { DEFAULT_ORGANISATION_POLICY } from '@/lib/admin/organisation-policy';
import { useAuthStore } from '@/stores/auth-store';
import { useIdentityStore } from '@/stores/identity-store';
import { useAccountStore } from '@/stores/account-store';
import { useSettingsStore } from '@/stores/settings-store';
import { usePolicyStore } from '@/stores/policy-store';

// Settings > Account > Addresses and signatures (ui-pass settings-02, concept
// A): the addresses as a list, the chosen one beside it with its name,
// signature, new mail, reply-to, default and delete. Addresses used to be a
// dialog behind "Edit addresses…" and their signatures a list of editors at
// the bottom of Composing.

const config = vi.hoisted(() => ({ rememberMeEnabled: true }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => config, getCachedConfig: () => config }));
const media = vi.hoisted(() => ({ phone: false }));
vi.mock('@/hooks/use-media-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/use-media-query')>()),
  useIsMobile: () => media.phone,
}));
vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

const { AddressesSection } = await import('../addresses-section');

const identity = (id: string, email: string, extra: Partial<Identity> = {}): Identity => ({
  id, name: id.toUpperCase(), email, textSignature: '', htmlSignature: '', mayDelete: true, ...extra,
});

const updateIdentity = vi.fn();
const deleteIdentity = vi.fn();
const createIdentity = vi.fn();
const getIdentities = vi.fn();
const updateBulwarkMetadata = vi.fn();

const initial = {
  auth: useAuthStore.getState(),
  identity: useIdentityStore.getState(),
  account: useAccountStore.getState(),
};

function setIdentities(ids: Identity[]) {
  useIdentityStore.setState({ identities: ids });
  getIdentities.mockResolvedValue(ids);
}

beforeEach(() => {
  media.phone = false;
  config.rememberMeEnabled = true;
  updateIdentity.mockReset().mockResolvedValue(undefined);
  deleteIdentity.mockReset().mockResolvedValue(undefined);
  createIdentity.mockReset().mockImplementation(async (name: string, email: string) => identity('new', email, { name }));
  updateBulwarkMetadata.mockReset().mockResolvedValue({});
  useSettingsStore.getState().resetToDefaults();
  // The plain text box: the formatting editor needs a real browser.
  useSettingsStore.setState({ plainTextMode: true });
  useAccountStore.setState({ activeAccountId: 'acc-a' });
  setIdentities([identity('work', 'sam@work.test', { textSignature: 'Sam' }), identity('home', 'sam@home.test')]);
  useAuthStore.setState({
    client: {
      updateIdentity, deleteIdentity, createIdentity, getIdentities,
      getAccountId: () => 'jmap-acc', advertisesPrivateBulwarkMetadata: () => true,
      getBulwarkMetadata: async () => ({}), updateBulwarkMetadata,
    },
    username: 'sam@work.test',
    refreshIdentities: vi.fn(),
    syncIdentities: vi.fn(),
  } as never);
});

afterEach(() => {
  vi.useRealTimers();
  useAuthStore.setState(initial.auth, true);
  useIdentityStore.setState(initial.identity, true);
  useAccountStore.setState(initial.account, true);
  usePolicyStore.setState({ policy: DEFAULT_POLICY, rawPolicy: DEFAULT_POLICY });
});

const rows = () => screen.getAllByTestId('address-row');
const rowOf = (email: string) => rows().find((el) => el.getAttribute('data-address') === email)!;
const detail = () => screen.getByTestId('address-detail');
const signatureBox = () => within(detail()).getByTestId('address-signature');

describe('the list and the chosen address', () => {
  it('lists every address and opens the default one beside the list', () => {
    render(<AddressesSection />);
    expect(rows().map((el) => el.getAttribute('data-address'))).toEqual(['sam@work.test', 'sam@home.test']);
    expect(detail()).toHaveAttribute('data-address', 'sam@work.test');
    expect(rowOf('sam@work.test')).toHaveAttribute('aria-current', 'true');
    // The default address carries the filled star in the list.
    expect(within(rowOf('sam@work.test')).getByTestId('address-default-star')).toBeTruthy();
    expect(within(rowOf('sam@home.test')).queryByTestId('address-default-star')).toBeNull();
  });

  it('opens another address with its own signature', () => {
    render(<AddressesSection />);
    fireEvent.click(rowOf('sam@home.test'));
    expect(detail()).toHaveAttribute('data-address', 'sam@home.test');
    expect(within(signatureBox()).getByRole('textbox')).toHaveValue('');
    fireEvent.click(rowOf('sam@work.test'));
    expect(within(signatureBox()).getByRole('textbox')).toHaveValue('Sam');
  });

  it('filters a long list by address', () => {
    setIdentities(Array.from({ length: 12 }, (_, n) => identity(`id${n}`, `user${n}@alias.test`)));
    render(<AddressesSection />);
    fireEvent.change(screen.getByTestId('address-filter'), { target: { value: 'user11@' } });
    expect(rows().map((el) => el.getAttribute('data-address'))).toEqual(['user11@alias.test']);
  });

  it('shows no filter for a short list', () => {
    render(<AddressesSection />);
    expect(screen.queryByTestId('address-filter')).toBeNull();
  });
});

describe('the signature of an address', () => {
  beforeEach(() => { vi.useFakeTimers(); });

  it('is saved once typing pauses', async () => {
    render(<AddressesSection />);
    fireEvent.click(rowOf('sam@home.test'));
    fireEvent.change(within(signatureBox()).getByRole('textbox'), { target: { value: 'Cheers, Sam' } });
    expect(updateIdentity).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(updateIdentity).toHaveBeenCalledWith('home', { htmlSignature: null, textSignature: 'Cheers, Sam' });
    expect(useIdentityStore.getState().identities.find((i) => i.id === 'home')?.textSignature).toBe('Cheers, Sam');
    expect(screen.getByText('saved')).toBeTruthy();
  });

  it('is saved at once when the field loses focus', async () => {
    render(<AddressesSection />);
    const box = within(signatureBox()).getByRole('textbox');
    fireEvent.change(box, { target: { value: 'Sam Lee' } });
    await act(async () => { fireEvent.blur(box); });
    expect(updateIdentity).toHaveBeenCalledWith('work', { htmlSignature: null, textSignature: 'Sam Lee' });
  });

  it('is saved when another address opens before the pause', async () => {
    render(<AddressesSection />);
    fireEvent.change(within(signatureBox()).getByRole('textbox'), { target: { value: 'Sam at work' } });
    await act(async () => { fireEvent.click(rowOf('sam@home.test')); });
    expect(updateIdentity).toHaveBeenCalledWith('work', { htmlSignature: null, textSignature: 'Sam at work' });
  });

  // #2032: the server's limit is learnt from its refusal, not fixed at 2047 bytes.
  it('sends no longer one once the server refused a size', async () => {
    updateIdentity.mockRejectedValueOnce(new SignatureRefusedError('Field could not be set.'));
    render(<AddressesSection />);
    const box = () => within(signatureBox()).getByRole('textbox');
    fireEvent.change(box(), { target: { value: 'x'.repeat(3000) } });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(screen.getByTestId('signature-size').textContent).toMatch(/^signature_refused/);
    fireEvent.change(box(), { target: { value: 'x'.repeat(3001) } });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(updateIdentity).toHaveBeenCalledTimes(1);
    fireEvent.change(box(), { target: { value: 'x'.repeat(2500) } });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(updateIdentity).toHaveBeenLastCalledWith('work', { htmlSignature: null, textSignature: 'x'.repeat(2500) });
  });
});

// #1190: an address can use another address's signature instead of a copy that drifts.
describe('one signature for several addresses', () => {
  const picker = () => within(detail()).getByTestId('signature-source') as HTMLSelectElement;

  it('copies the chosen signature to the address and shows it read-only', async () => {
    render(<AddressesSection />);
    fireEvent.click(rowOf('sam@home.test'));
    await act(async () => { fireEvent.change(picker(), { target: { value: 'work' } }); });
    expect(useSettingsStore.getState().signatureSources).toEqual({ 'acc-a': { home: 'work' } });
    expect(updateIdentity).toHaveBeenCalledWith('home', { htmlSignature: null, textSignature: 'Sam' });
    expect(within(detail()).queryByTestId('address-signature')).toBeNull();
    expect(within(detail()).getByTestId('shared-signature-note')).toBeTruthy();
    expect(within(detail()).getByTestId('identity-locked-signature')).toHaveTextContent('Sam');
  });

  it('writes an edit of the signature to the addresses that use it', async () => {
    vi.useFakeTimers();
    useSettingsStore.setState({ signatureSources: { 'acc-a': { home: 'work' } } });
    render(<AddressesSection />);
    fireEvent.change(within(signatureBox()).getByRole('textbox'), { target: { value: 'Sam Lee' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(updateIdentity).toHaveBeenCalledWith('work', { htmlSignature: null, textSignature: 'Sam Lee' });
    expect(updateIdentity).toHaveBeenCalledWith('home', { htmlSignature: null, textSignature: 'Sam Lee' });
  });

  it('goes back to a signature of its own', async () => {
    useSettingsStore.setState({ signatureSources: { 'acc-a': { home: 'work' } } });
    render(<AddressesSection />);
    fireEvent.click(rowOf('sam@home.test'));
    await act(async () => { fireEvent.change(picker(), { target: { value: '' } }); });
    expect(useSettingsStore.getState().signatureSources).toEqual({});
    expect(within(signatureBox()).getByRole('textbox')).toBeTruthy();
  });

  it('offers no choice with one address', () => {
    setIdentities([identity('work', 'sam@work.test')]);
    render(<AddressesSection />);
    expect(screen.queryByTestId('signature-source')).toBeNull();
  });
});

describe('name, reply-to and Bcc', () => {
  it('saves the name when the field loses focus, also an empty one', async () => {
    render(<AddressesSection />);
    const name = within(detail()).getByLabelText('label');
    fireEvent.change(name, { target: { value: '' } });
    await act(async () => { fireEvent.blur(name); });
    expect(updateIdentity).toHaveBeenCalledWith('work', { name: '' });
  });

  it('sends a name and a reply-to that failed to save again', async () => {
    render(<AddressesSection />);
    updateIdentity.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'));
    const name = within(detail()).getByLabelText('label');
    const replyTo = screen.getByTestId('address-reply-to');
    fireEvent.change(name, { target: { value: 'Samira' } });
    fireEvent.change(replyTo, { target: { value: 'help@work.test' } });
    for (const field of [name, replyTo]) await act(async () => { fireEvent.blur(field); });
    expect(screen.getByText('save_failed')).toBeInTheDocument();
    updateIdentity.mockClear();
    for (const field of [name, replyTo]) await act(async () => { fireEvent.submit(field.closest('form')!); });
    expect(updateIdentity).toHaveBeenCalledWith('work', { name: 'Samira' });
    expect(updateIdentity).toHaveBeenCalledWith('work', { replyTo: [{ email: 'help@work.test' }] });
  });

  it('saves a reply-to address and refuses a broken one with the reason', async () => {
    render(<AddressesSection />);
    const field = screen.getByTestId('address-reply-to');
    fireEvent.change(field, { target: { value: 'not an address' } });
    await act(async () => { fireEvent.blur(field); });
    expect(updateIdentity).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('invalid_emails');
    fireEvent.change(field, { target: { value: 'help@work.test' } });
    await act(async () => { fireEvent.blur(field); });
    expect(updateIdentity).toHaveBeenCalledWith('work', { replyTo: [{ email: 'help@work.test' }] });
  });

  it('stores a reply-to on an international domain in ASCII form and shows it as typed', async () => {
    setIdentities([identity('work', 'sam@work.test', { bcc: [{ email: 'archive@xn--bcher-kva.de' }] })]);
    render(<AddressesSection />);
    expect(screen.getByTestId('address-bcc')).toHaveValue('archive@bücher.de');
    const field = screen.getByTestId('address-reply-to');
    fireEvent.change(field, { target: { value: 'help@bücher.de' } });
    await act(async () => { fireEvent.blur(field); });
    expect(updateIdentity).toHaveBeenCalledWith('work', { replyTo: [{ email: 'help@xn--bcher-kva.de' }] });
    expect(field).toHaveValue('help@bücher.de');
  });

  it('shows Bcc only with advanced settings on or when it is set', () => {
    const { unmount } = render(<AddressesSection />);
    expect(screen.queryByTestId('address-bcc')).toBeNull();
    unmount();
    setIdentities([identity('work', 'sam@work.test', { bcc: [{ email: 'archive@work.test' }] })]);
    render(<AddressesSection />);
    expect(screen.getByTestId('address-bcc')).toHaveValue('archive@work.test');
  });
});

describe('default, new mail and delete', () => {
  it('marks the default and makes another address the default for this account (#1644)', () => {
    render(<AddressesSection />);
    expect(screen.getByTestId('address-is-default')).toBeTruthy();
    fireEvent.click(rowOf('sam@home.test'));
    fireEvent.click(screen.getByTestId('address-make-default'));
    expect(useIdentityStore.getState()).toMatchObject({ preferredPrimaryId: 'home', preferredPrimaryAccountId: 'acc-a' });
    expect(useSettingsStore.getState().preferredIdentityIds).toEqual({ 'acc-a': 'home' });
    expect(updateBulwarkMetadata).toHaveBeenCalledWith('jmap-acc', [
      { key: 'preferred-identity', value: { id: 'home' } },
    ], { private: true });
    expect(rows()[0]).toHaveAttribute('data-address', 'sam@home.test');
  });

  // #1673: an address can be kept for replies only; the default one can't.
  it('has the new-mail switch on the other addresses only, and keeps it per account', () => {
    render(<AddressesSection />);
    expect(screen.queryByTestId('identity-offer-new-mail')).toBeNull();
    fireEvent.click(rowOf('sam@home.test'));
    const toggle = screen.getByTestId('identity-offer-new-mail');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);
    expect(useSettingsStore.getState().replyOnlyIdentities).toEqual({ 'acc-a': ['home'] });
    // Becoming the default offers it again.
    fireEvent.click(screen.getByTestId('address-make-default'));
    expect(useSettingsStore.getState().replyOnlyIdentities).toEqual({});
  });

  // settings-p3-20: no Delete on the default address, also when it is the only one.
  it('offers Delete on the other addresses, not on the default one', () => {
    render(<AddressesSection />);
    expect(screen.queryByTestId('address-delete')).toBeNull();
    fireEvent.click(rowOf('sam@home.test'));
    expect(screen.getByTestId('address-delete')).toBeTruthy();
  });

  it('says why an address the server keeps has no Delete', () => {
    setIdentities([identity('work', 'sam@work.test'), identity('family', 'family@home.test', { mayDelete: false })]);
    render(<AddressesSection />);
    fireEvent.click(rowOf('family@home.test'));
    expect(screen.queryByTestId('address-delete')).toBeNull();
    expect(screen.getByTestId('address-cannot-delete')).toHaveTextContent('cannot_delete');
  });

  it('deletes after asking, and opens the default address again', async () => {
    render(<AddressesSection />);
    fireEvent.click(rowOf('sam@home.test'));
    fireEvent.click(screen.getByTestId('address-delete'));
    getIdentities.mockResolvedValue([identity('work', 'sam@work.test')]);
    fireEvent.click(within(await screen.findByRole('group')).getByRole('button', { name: 'delete' }));
    await waitFor(() => expect(deleteIdentity).toHaveBeenCalledWith('home'));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(detail()).toHaveAttribute('data-address', 'sam@work.test');
  });
});

describe('a login switched to while an address was deleted', () => {
  it('keeps the addresses of the login switched to', async () => {
    render(<AddressesSection />);
    fireEvent.click(rowOf('sam@home.test'));
    fireEvent.click(screen.getByTestId('address-delete'));
    let answer: (ids: Identity[]) => void = () => {};
    getIdentities.mockImplementation(() => new Promise<Identity[]>((resolve) => { answer = resolve; }));
    fireEvent.click(within(await screen.findByRole('group')).getByRole('button', { name: 'delete' }));
    await waitFor(() => expect(getIdentities).toHaveBeenCalled());
    const other = [identity('b-main', 'bea@other.test')];
    act(() => {
      useAuthStore.setState({ client: { getIdentities: vi.fn().mockResolvedValue(other) } } as never);
      useIdentityStore.setState({ identities: other });
    });
    await act(async () => { answer([identity('work', 'sam@work.test')]); await new Promise((r) => setTimeout(r, 20)); });
    expect(useIdentityStore.getState().identities.map((i) => i.email)).toEqual(['bea@other.test']);
  });
});

describe('adding an address', () => {
  it('asks for the address and the name, then opens the new address', async () => {
    render(<AddressesSection />);
    fireEvent.click(screen.getByTestId('address-add'));
    const form = screen.getByTestId('address-new');
    fireEvent.change(within(form).getByLabelText('email_label'), { target: { value: 'sam@shop.test' } });
    fireEvent.change(within(form).getByLabelText('label'), { target: { value: 'Sam Shop' } });
    getIdentities.mockResolvedValue([
      identity('work', 'sam@work.test'), identity('home', 'sam@home.test'), identity('new', 'sam@shop.test', { name: 'Sam Shop' }),
    ]);
    await act(async () => { fireEvent.submit(form); });
    expect(createIdentity).toHaveBeenCalledWith('Sam Shop', 'sam@shop.test', undefined, undefined, undefined, undefined);
    await waitFor(() => expect(detail()).toHaveAttribute('data-address', 'sam@shop.test'));
  });

  it('says why a broken address is refused', async () => {
    render(<AddressesSection />);
    fireEvent.click(screen.getByTestId('address-add'));
    await act(async () => { fireEvent.submit(screen.getByTestId('address-new')); });
    expect(createIdentity).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('email_invalid');
  });

  // R5: a half-filled address is only dropped once the user says so.
  it('asks before another address drops what was typed', async () => {
    render(<AddressesSection />);
    fireEvent.click(screen.getByTestId('address-add'));
    fireEvent.change(screen.getByLabelText('email_label'), { target: { value: 'sam@sh' } });
    fireEvent.click(rowOf('sam@home.test'));
    fireEvent.click(await screen.findByRole('button', { name: 'keep_editing' }));
    expect(screen.getByDisplayValue('sam@sh')).toBeTruthy();
    fireEvent.click(rowOf('sam@home.test'));
    fireEvent.click(await screen.findByRole('button', { name: 'discard' }));
    await waitFor(() => expect(detail()).toHaveAttribute('data-address', 'sam@home.test'));
  });
});

describe('the organisation signature', () => {
  const SIGNATURE = { html: '<p>{name}<br>Phone: {phone}</p>', text: '', fields: ['phone' as const] };
  function setPolicy(restriction?: { locked?: boolean; hidden?: boolean }) {
    const policy: SettingsPolicy = {
      ...DEFAULT_POLICY,
      restrictions: restriction ? { signature: restriction } : {},
      organisation: { ...DEFAULT_ORGANISATION_POLICY, signature: SIGNATURE },
    };
    usePolicyStore.setState({ policy, rawPolicy: policy, subject: null });
  }

  it('shows the filled-in organisation signature read-only when locked, with no choice of signature', () => {
    setPolicy({ locked: true });
    render(<AddressesSection />);
    const locked = within(detail()).getByTestId('identity-locked-signature');
    // The template filled in with the address's name; the empty phone line is left out.
    expect(locked.innerHTML).toContain('<p>WORK</p>');
    expect(locked.querySelector('[data-org-locked]')).not.toBeNull();
    expect(within(detail()).queryByTestId('address-signature')).toBeNull();
    expect(within(detail()).queryByTestId('signature-source')).toBeNull();
  });

  it('shows no signature when hidden', () => {
    setPolicy({ hidden: true });
    render(<AddressesSection />);
    expect(within(detail()).queryByTestId('identity-locked-signature')).toBeNull();
    expect(within(detail()).queryByTestId('address-signature')).toBeNull();
  });

  it('keeps the editor, with a hint, when not restricted', () => {
    setPolicy();
    render(<AddressesSection />);
    expect(within(detail()).getByTestId('address-signature')).toBeTruthy();
    expect(within(detail()).getByTestId('identity-org-signature-default')).toHaveTextContent('identity_default');
  });
});

describe('embedding the signature pictures', () => {
  const LOGO = '<p>Sam<img src="https://brand.test/logo.png"></p>';

  it('hides the option when the server cannot embed pictures', () => {
    config.rememberMeEnabled = false;
    useSettingsStore.setState({ plainTextMode: false });
    setIdentities([identity('work', 'sam@work.test', { htmlSignature: LOGO })]);
    render(<AddressesSection />);
    expect(screen.queryByTestId('signature-embed-images')).toBeNull();
  });

  it('shows a mixed selection when only some pictures are marked', () => {
    useSettingsStore.setState({ plainTextMode: false });
    const htmlSignature = LOGO + '<img src="https://brand.test/icon.png" class="bulwark-embed">';
    setIdentities([identity('work', 'sam@work.test', { htmlSignature })]);
    render(<AddressesSection />);
    const box = screen.getByTestId('signature-embed-images');
    expect(box).toBePartiallyChecked();
    fireEvent.click(box);
    expect(box).toBeChecked();
  });

  it('marks the pictures and saves the signature', async () => {
    vi.useFakeTimers();
    useSettingsStore.setState({ plainTextMode: false });
    setIdentities([identity('work', 'sam@work.test', { htmlSignature: LOGO, textSignature: 'Sam' })]);
    render(<AddressesSection />);
    const box = screen.getByTestId('signature-embed-images');
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    expect(box).toBeChecked();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(updateIdentity).toHaveBeenCalledWith('work', expect.objectContaining({
      htmlSignature: expect.stringContaining('bulwark-embed'), textSignature: 'Sam',
    }));
  });

  it('is not offered without a picture', () => {
    useSettingsStore.setState({ plainTextMode: false });
    setIdentities([identity('work', 'sam@work.test', { htmlSignature: '<p>Sam</p>' })]);
    render(<AddressesSection />);
    expect(screen.queryByTestId('signature-embed-images')).toBeNull();
  });
});

describe('on a phone', () => {
  beforeEach(() => { media.phone = true; });

  it('shows the list first and opens an address as a screen of its own', async () => {
    render(<AddressesSection />);
    expect(screen.queryByTestId('address-detail')).toBeNull();
    fireEvent.click(rowOf('sam@home.test'));
    const screenEl = screen.getByTestId('address-screen');
    expect(screenEl.parentElement).toBe(document.body);
    expect(within(screenEl).getByTestId('address-detail')).toHaveAttribute('data-address', 'sam@home.test');
    expect(within(screenEl).getByRole('heading')).toHaveTextContent('HOME');
    fireEvent.click(within(screenEl).getByRole('button', { name: 'back' }));
    await waitFor(() => expect(screen.queryByTestId('address-screen')).toBeNull());
  });

  it('closes the screen with Escape', async () => {
    render(<AddressesSection />);
    fireEvent.click(rowOf('sam@work.test'));
    fireEvent.keyDown(screen.getByTestId('address-screen'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('address-screen')).toBeNull());
  });
});
