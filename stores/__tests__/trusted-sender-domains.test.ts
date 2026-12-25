import { beforeEach, describe, expect, it } from 'vitest';
import { trustedSenderDomain, useSettingsStore } from '../settings-store';

describe('trusted sender domains (#2328)', () => {
  beforeEach(() => {
    useSettingsStore.setState({ trustedSenders: [] });
  });

  it('matches every address in a trusted domain, but not a lookalike or subdomain', () => {
    useSettingsStore.getState().addTrustedSender('@Company.Example');
    expect(useSettingsStore.getState().trustedSenders).toEqual(['@company.example']);
    expect(trustedSenderDomain('@company.example')).toBe('company.example');
    for (const address of ['alice@company.example', 'BOB@COMPANY.EXAMPLE', 'billing@company.example']) {
      expect(useSettingsStore.getState().isSenderTrusted(address)).toBe(true);
    }
    expect(useSettingsStore.getState().isSenderTrusted('alice@notcompany.example')).toBe(false);
    expect(useSettingsStore.getState().isSenderTrusted('alice@mail.company.example')).toBe(false);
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
    expect(useSettingsStore.getState().trustedSenders).toEqual([]);
    expect(trustedSenderDomain('@localhost')).toBeUndefined();
  });
});
