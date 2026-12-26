import { beforeEach, describe, expect, it } from 'vitest';
import { domainToTrust, trustedSenderDomain } from '@/lib/trust-domain';
import { useSettingsStore } from '../settings-store';

describe('trusted sender domains (#2328)', () => {
  beforeEach(() => {
    useSettingsStore.setState({ trustedSenders: [] });
  });

  it('matches every address in a trusted domain and below it, but not a lookalike', () => {
    useSettingsStore.getState().addTrustedSender('@Company.Example');
    expect(useSettingsStore.getState().trustedSenders).toEqual(['@company.example']);
    expect(trustedSenderDomain('@company.example')).toBe('company.example');
    for (const address of ['alice@company.example', 'BOB@COMPANY.EXAMPLE', 'billing@company.example']) {
      expect(useSettingsStore.getState().isSenderTrusted(address)).toBe(true);
    }
    expect(useSettingsStore.getState().isSenderTrusted('alice@notcompany.example')).toBe(false);
    expect(useSettingsStore.getState().isSenderTrusted('alice@mail.company.example')).toBe(true);
    expect(useSettingsStore.getState().isSenderTrusted('a@company.example@evil.test')).toBe(false);
    expect(useSettingsStore.getState().isSenderTrusted('@company.example')).toBe(false);
  });

  it('keeps individual trusted addresses alongside domain entries and removes either', () => {
    const store = useSettingsStore.getState();
    store.addTrustedSender('Carol <carol@other.test>');
    store.addTrustedSender('@company.example');
    expect(useSettingsStore.getState().trustedSenders).toEqual(['carol@other.test', '@company.example']);
    expect(useSettingsStore.getState().isSenderTrusted('carol@other.test')).toBe(true);
    expect(useSettingsStore.getState().isSenderTrusted('dave@other.test')).toBe(false);

    useSettingsStore.getState().removeTrustedSender('@company.example');
    expect(useSettingsStore.getState().trustedSenders).toEqual(['carol@other.test']);
    expect(useSettingsStore.getState().isSenderTrusted('alice@company.example')).toBe(false);
    expect(useSettingsStore.getState().isSenderTrusted('carol@other.test')).toBe(true);
  });

  it('refuses malformed domain entries', () => {
    useSettingsStore.getState().addTrustedSender('@');
    useSettingsStore.getState().addTrustedSender('@localhost');
    useSettingsStore.getState().addTrustedSender('@company.example evil');
    useSettingsStore.getState().addTrustedSender('@co.uk');
    expect(useSettingsStore.getState().trustedSenders).toEqual([]);
    expect(trustedSenderDomain('@localhost')).toBeUndefined();
  });

  it('offers no domain that a mailbox provider shares with everyone, nor one it could not keep', () => {
    expect(domainToTrust('News@Mail.Shop.example')).toBe('mail.shop.example');
    for (const address of ['ann@gmail.com', 'ann@outlook.de', 'root@localhost', 'ann@bücher.example', 'ann', undefined]) {
      expect(domainToTrust(address)).toBeUndefined();
    }
  });
});
