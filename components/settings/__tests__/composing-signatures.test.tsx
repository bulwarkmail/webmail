import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComposingSettings } from '../composing-settings';
import { useSettingsStore } from '@/stores/settings-store';
import { useAuthStore } from '@/stores/auth-store';
import { useIdentityStore } from '@/stores/identity-store';
import { useAccountStore } from '@/stores/account-store';
import type { Identity } from '@/lib/jmap/types';
import { SignatureRefusedError } from '@/lib/jmap/signature-error';

// settings-p2-3: the signature was four clicks deep (Composing > "Email
// addresses" > Account > Manage identities > Edit identity). Composing now
// holds each address with its signature editor, saved as you type.

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => 'en',
}));
vi.mock('../template-settings', () => ({ TemplateSettings: () => null }));
vi.mock('../proofreading-settings', () => ({ ProofreadingSettings: () => null }));

const identity = (id: string, email: string, textSignature = ''): Identity => ({
  id, name: id.toUpperCase(), email, textSignature, htmlSignature: '', mayDelete: true,
});

const updateIdentity = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  updateIdentity.mockReset().mockResolvedValue(undefined);
  useSettingsStore.getState().resetToDefaults();
  // The plain text box: the formatting editor needs a real browser.
  useSettingsStore.setState({ plainTextMode: true });
  const ids = [identity('work', 'sam@work.test', 'Sam'), identity('home', 'sam@home.test')];
  useIdentityStore.setState({ identities: ids });
  useAuthStore.setState({ client: { updateIdentity, hasDelayedSend: () => false } as never, identities: ids, primaryIdentity: ids[0] });
});

afterEach(() => {
  vi.useRealTimers();
});

const editorOf = (email: string) => {
  const box = screen.getAllByTestId('address-signature').find((el) => el.getAttribute('data-address') === email)!;
  return within(box).getByRole('textbox');
};

describe('Composing > Signatures', () => {
  it('shows every sending address with its signature on the page', () => {
    render(<ComposingSettings />);
    expect(screen.getAllByTestId('address-signature').map((el) => el.getAttribute('data-address')))
      .toEqual(['sam@work.test', 'sam@home.test']);
    expect(editorOf('sam@work.test')).toHaveValue('Sam');
    expect(screen.getByText('WORK <sam@work.test>')).toBeTruthy();
  });

  it('saves a signature to its address once typing pauses', async () => {
    render(<ComposingSettings />);
    fireEvent.change(editorOf('sam@home.test'), { target: { value: 'Cheers, Sam' } });
    expect(updateIdentity).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(updateIdentity).toHaveBeenCalledTimes(1);
    expect(updateIdentity).toHaveBeenCalledWith('home', { htmlSignature: null, textSignature: 'Cheers, Sam' });
    expect(useIdentityStore.getState().identities.find((i) => i.id === 'home')?.textSignature).toBe('Cheers, Sam');
    expect(screen.getByText('saved')).toBeTruthy();
  });

  it('saves at once when the field loses focus', async () => {
    render(<ComposingSettings />);
    fireEvent.change(editorOf('sam@work.test'), { target: { value: 'Sam Lee' } });
    await act(async () => { fireEvent.blur(editorOf('sam@work.test')); });
    expect(updateIdentity).toHaveBeenCalledWith('work', { htmlSignature: null, textSignature: 'Sam Lee' });
  });

  // #2032: the server's limit is learnt from its refusal, not fixed at 2047 bytes.
  it('saves a long signature, and sends no longer one once the server refused a size', async () => {
    updateIdentity.mockRejectedValueOnce(new SignatureRefusedError('Field could not be set.'));
    render(<ComposingSettings />);
    fireEvent.change(editorOf('sam@work.test'), { target: { value: 'x'.repeat(3000) } });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(updateIdentity).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('signature-size').textContent).toMatch(/^signature_refused/);

    fireEvent.change(editorOf('sam@work.test'), { target: { value: 'x'.repeat(3001) } });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(updateIdentity).toHaveBeenCalledTimes(1);

    fireEvent.change(editorOf('sam@work.test'), { target: { value: 'x'.repeat(2500) } });
    expect(screen.queryByTestId('signature-size')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(updateIdentity).toHaveBeenLastCalledWith('work', { htmlSignature: null, textSignature: 'x'.repeat(2500) });
  });

  it('shows one editor without an address line when there is one address', () => {
    const only = [identity('work', 'sam@work.test', 'Sam')];
    useIdentityStore.setState({ identities: only });
    render(<ComposingSettings />);
    expect(screen.getAllByTestId('address-signature')).toHaveLength(1);
    expect(screen.queryByText('WORK <sam@work.test>')).toBeNull();
  });
});

// #1190: an address can use another address's signature instead of a copy
// that drifts. The signature still goes on its own identity on the server.
describe('Composing > Signatures, one signature for several addresses', () => {
  beforeEach(() => {
    useAccountStore.setState({ activeAccountId: 'acc-a' });
    useSettingsStore.setState({ signatureSources: {} });
  });
  afterEach(() => {
    useAccountStore.setState({ activeAccountId: null });
  });

  const boxOf = (email: string) => screen.getAllByTestId('address-signature').find((el) => el.getAttribute('data-address') === email)!;
  const pickerOf = (email: string) => within(boxOf(email)).getByTestId('signature-source') as HTMLSelectElement;

  it('copies the chosen signature to the address and shows it read-only', async () => {
    render(<ComposingSettings />);
    await act(async () => { fireEvent.change(pickerOf('sam@home.test'), { target: { value: 'work' } }); });
    expect(useSettingsStore.getState().signatureSources).toEqual({ 'acc-a': { home: 'work' } });
    expect(updateIdentity).toHaveBeenCalledWith('home', { htmlSignature: null, textSignature: 'Sam' });
    expect(within(boxOf('sam@home.test')).queryByRole('textbox')).toBeNull();
    expect(within(boxOf('sam@home.test')).getByTestId('shared-signature-note')).toBeTruthy();
  });

  it('writes an edit of the signature to the addresses that use it', async () => {
    useSettingsStore.setState({ signatureSources: { 'acc-a': { home: 'work' } } });
    render(<ComposingSettings />);
    fireEvent.change(editorOf('sam@work.test'), { target: { value: 'Sam Lee' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(updateIdentity).toHaveBeenCalledWith('work', { htmlSignature: null, textSignature: 'Sam Lee' });
    expect(updateIdentity).toHaveBeenCalledWith('home', { htmlSignature: null, textSignature: 'Sam Lee' });
  });

  it('goes back to an editor of its own', async () => {
    useSettingsStore.setState({ signatureSources: { 'acc-a': { home: 'work' } } });
    render(<ComposingSettings />);
    await act(async () => { fireEvent.change(pickerOf('sam@home.test'), { target: { value: '' } }); });
    expect(useSettingsStore.getState().signatureSources).toEqual({});
    expect(within(boxOf('sam@home.test')).getByRole('textbox')).toBeTruthy();
  });

  it('offers no picker with one address', () => {
    useIdentityStore.setState({ identities: [identity('work', 'sam@work.test', 'Sam')] });
    render(<ComposingSettings />);
    expect(screen.queryByTestId('signature-source')).toBeNull();
  });
});

// Many aliases: an editor per address made the page slow. From four
// addresses on, each is a row with a preview; "Edit" opens one editor.
describe('Composing > Signatures, many addresses', () => {
  const many = (count: number) => Array.from({ length: count }, (_, n) => identity(`id${n}`, `user${n}@alias.test`, `Sig ${n}`));
  const rowOf = (email: string) => screen.getAllByTestId('address-signature').find((el) => el.getAttribute('data-address') === email)!;
  // The signature editors alone: the page holds other text fields too.
  const editors = () => screen.queryAllByTestId('address-signature').flatMap((el) => within(el).queryAllByRole('textbox'));

  beforeEach(() => {
    useIdentityStore.setState({ identities: many(50) });
  });

  it('lists every address as a row with its preview and mounts zero editors', () => {
    render(<ComposingSettings />);
    expect(screen.getAllByTestId('address-signature')).toHaveLength(50);
    expect(editors()).toHaveLength(0);
    expect(within(rowOf('user7@alias.test')).getByTestId('signature-preview').textContent).toBe('Sig 7');
  });

  it('previews a formatted signature as text', () => {
    const ids = many(50);
    ids[3] = { ...ids[3], textSignature: null, htmlSignature: '<style>p { color: red }</style><p>Tom &amp; Jerry&nbsp;Ltd</p>' };
    useIdentityStore.setState({ identities: ids });
    render(<ComposingSettings />);
    expect(within(rowOf('user3@alias.test')).getByTestId('signature-preview').textContent).toBe('Tom & Jerry Ltd');
  });

  it('opens the editor of the row asked for, and that one alone', () => {
    render(<ComposingSettings />);
    fireEvent.click(within(rowOf('user7@alias.test')).getByTestId('signature-edit'));
    expect(editors()).toHaveLength(1);
    expect(within(rowOf('user7@alias.test')).getByRole('textbox')).toHaveValue('Sig 7');
  });

  it('saves the open row when another row opens', async () => {
    render(<ComposingSettings />);
    fireEvent.click(within(rowOf('user7@alias.test')).getByTestId('signature-edit'));
    fireEvent.change(within(rowOf('user7@alias.test')).getByRole('textbox'), { target: { value: 'Sam at seven' } });
    await act(async () => { fireEvent.click(within(rowOf('user9@alias.test')).getByTestId('signature-edit')); });
    expect(updateIdentity).toHaveBeenCalledWith('id7', { htmlSignature: null, textSignature: 'Sam at seven' });
    expect(editors()).toHaveLength(1);
    expect(within(rowOf('user9@alias.test')).getByRole('textbox')).toHaveValue('Sig 9');
  });

  it('closes the open row with Done', () => {
    render(<ComposingSettings />);
    fireEvent.click(within(rowOf('user7@alias.test')).getByTestId('signature-edit'));
    fireEvent.click(within(rowOf('user7@alias.test')).getByTestId('signature-edit'));
    expect(editors()).toHaveLength(0);
  });

  it('filters the rows by address', () => {
    render(<ComposingSettings />);
    fireEvent.change(screen.getByTestId('signature-filter'), { target: { value: 'user12@' } });
    expect(screen.getAllByTestId('address-signature').map((el) => el.getAttribute('data-address'))).toEqual(['user12@alias.test']);
  });

  it('keeps an editor per address up to three addresses, without a filter', () => {
    useIdentityStore.setState({ identities: many(3) });
    render(<ComposingSettings />);
    expect(editors()).toHaveLength(3);
    expect(screen.queryByTestId('signature-filter')).toBeNull();
  });
});
