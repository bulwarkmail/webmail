import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { exportContact, exportContacts, exportGroup, useContactExportBusy } from '../contact-export';
import { membersOfGroup } from '@/lib/contacts/merge';
import { parseVCard } from '@/lib/vcard/parse';
import { useAuthStore } from '@/stores/auth-store';
import { clearContactPhotoCache } from '@/lib/contact-photo-cache';
import type { BlobBatch } from '@/lib/jmap/core/blobs';
import type { ContactCard } from '@/lib/jmap/types';

const card = (id: string, media: ContactCard['media']): ContactCard => ({
  id,
  addressBookIds: {},
  accountId: 'a',
  name: { full: `Contact ${id}` },
  media,
});

describe('vCard export of contact photos', () => {
  const fetchBlob = vi.fn();
  const getContactsAccountId = () => 'a';
  let exported: Blob | undefined;

  beforeEach(() => {
    clearContactPhotoCache();
    fetchBlob.mockReset();
    exported = undefined;
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      exported = blob as Blob;
      return 'blob:vcf';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    useAuthStore.setState({ client: { fetchBlob, getContactsAccountId } as never });
  });

  afterEach(() => {
    useAuthStore.setState({ client: null });
    clearContactPhotoCache();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('fetches the Stalwart 1.0 photos of all cards in one Blob/get batch and writes them inline', async () => {
    const getBlobsAsBase64 = vi.fn(async (): Promise<BlobBatch> => ({
      data: new Map([['dbcX', '/9j/'], ['dbcLogo', 'iVBO']]),
      failed: [],
    }));
    useAuthStore.setState({ client: { fetchBlob, getContactsAccountId, getBlobsAsBase64 } as never });

    expect(await exportContacts([
      card('1', { photo: { kind: 'photo', blobId: 'dbcX', mediaType: 'image/jpeg' } }),
      card('2', { logo: { kind: 'logo', blobId: 'dbcLogo', mediaType: 'image/png' } }),
    ])).toBe(true);

    const vcf = await exported!.text();
    expect(getBlobsAsBase64).toHaveBeenCalledWith(['dbcX', 'dbcLogo'], 'a');
    expect(fetchBlob).not.toHaveBeenCalled();
    expect(vcf).toContain('PHOTO:data:image/jpeg;base64,/9j/');
    expect(vcf).toContain('LOGO:data:image/png;base64,iVBO');
  });

  it('downloads Stalwart 1.0 blob photos one by one when the client cannot batch them', async () => {
    fetchBlob.mockImplementation(async (_blobId: string, _name?: string, type?: string) =>
      new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type }));

    await exportContacts([
      card('1', { photo: { kind: 'photo', blobId: 'dbcX', mediaType: 'image/jpeg' } }),
      card('2', { logo: { kind: 'logo', blobId: 'dbcLogo', mediaType: 'image/png' } }),
    ]);

    const vcf = await exported!.text();
    expect(fetchBlob).toHaveBeenCalledWith('dbcX', 'photo', 'image/jpeg', 'a');
    expect(fetchBlob).toHaveBeenCalledWith('dbcLogo', 'logo', 'image/png', 'a');
    expect(vcf).toContain('PHOTO:data:image/jpeg;base64,/9j/');
    expect(vcf).toContain('LOGO:data:image/png;base64,/9j/');
  });

  it('writes Stalwart 0.16 photos without a media type too', async () => {
    await exportContacts([
      card('1', { m0: { kind: 'photo', uri: 'data:;base64,/9j/', mediaType: 'image/jpeg' } }),
      card('2', { m0: { kind: 'photo', uri: 'data:base64,/9j/' } }),
    ]);

    const vcf = await exported!.text();
    expect(fetchBlob).not.toHaveBeenCalled();
    expect(vcf).toContain('PHOTO:data:image/jpeg;base64,/9j/');
    expect(vcf).toContain('PHOTO:data:;base64,/9j/');
  });

  it('leaves out a photo that cannot be downloaded and exports the rest', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fetchBlob.mockRejectedValue(new Error('Failed to fetch blob: 404'));

    const done = exportContact(card('1', { photo: { kind: 'photo', blobId: 'dbcGone', mediaType: 'image/jpeg' } }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await done).toBe(true);

    const vcf = await exported!.text();
    expect(vcf).toContain('FN:Contact 1');
    expect(vcf).not.toContain('PHOTO');
  });

  it('says it is busy and ignores another export until the first is done', async () => {
    let deliver!: (batch: BlobBatch) => void;
    const getBlobsAsBase64 = vi.fn(() => new Promise<BlobBatch>((resolve) => { deliver = resolve; }));
    useAuthStore.setState({ client: { fetchBlob, getContactsAccountId, getBlobsAsBase64 } as never });
    const { result } = renderHook(() => useContactExportBusy());
    expect(result.current).toBe(false);

    let first!: Promise<boolean>;
    act(() => { first = exportContacts([card('1', { photo: { kind: 'photo', blobId: 'dbcX', mediaType: 'image/jpeg' } })]); });
    expect(result.current).toBe(true);

    // A second click, from any export button, while the photos download.
    expect(await exportContact(card('2', undefined))).toBe(false);
    expect(await exportContacts([card('3', undefined)])).toBe(false);

    await act(async () => {
      deliver({ data: new Map([['dbcX', '/9j/']]), failed: [] });
      expect(await first).toBe(true);
    });
    expect(result.current).toBe(false);
    expect(getBlobsAsBase64).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(await exported!.text()).toContain('FN:Contact 1');
  });

  it('keeps the file URL until the browser has taken the download', async () => {
    // Firefox starts the download from a task the click queues and loses it
    // when the URL is revoked in the click's own task.
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; rv:130.0) Gecko/20100101 Firefox/130.0');
    expect(await exportContact(card('1', undefined))).toBe(true);
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:vcf');
  });
});


describe('vCard export of a group', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('holds the group with its members, which an import puts together again', async () => {
    let exported: Blob | undefined;
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { exported = blob as Blob; return 'blob:vcf'; });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const alice: ContactCard = { ...card('1', undefined), uid: 'urn:uuid:aaaa' };
    const bob = card('2', undefined);
    const group: ContactCard = {
      ...card('g', undefined), uid: 'urn:uuid:gggg', kind: 'group', name: { full: 'Team' },
      members: { aaaa: true, 2: true, 'mailto:eve@example.com': true, gone: false },
    };

    expect(await exportGroup(group, [alice, bob])).toBe(true);

    const cards = parseVCard(await exported!.text());
    expect(cards.map((c) => c.name?.full)).toEqual(['Team', 'Contact 1', 'Contact 2']);
    expect(membersOfGroup(cards[0], cards).map((c) => c.name?.full)).toEqual(['Contact 1', 'Contact 2']);
    expect(Object.keys(cards[0].members ?? {})).toContain('mailto:eve@example.com');
    expect(Object.keys(cards[0].members ?? {})).toHaveLength(3);
  });

  it('exports groups alongside individuals with the same member uid rules, including cross-book, shared and empty groups', async () => {
    let exported: Blob | undefined;
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { exported = blob as Blob; return 'blob:vcf'; });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const alice: ContactCard = { ...card('c1', undefined), accountId: 'own', addressBookIds: { b1: true }, uid: 'urn:uuid:aaaa', name: { full: 'Alice' } };
    const bob: ContactCard = { ...card('c2', undefined), accountId: 'own', addressBookIds: { b2: true }, name: { full: 'Bob' } };
    const carol: ContactCard = {
      ...card('shared:c1', undefined), originalId: 'c1', accountId: 'shared', isShared: true,
      addressBookIds: { 'shared:ab': true }, name: { full: 'Carol' },
    };
    const crossBookGroup: ContactCard = {
      ...card('g1', undefined), accountId: 'own', addressBookIds: { b1: true }, uid: 'urn:uuid:g-proj',
      kind: 'group', name: { full: 'Project' },
      members: { aaaa: true, c2: true, 'mailto:eve@example.com': true, gone: false },
    };
    const sharedGroup: ContactCard = {
      ...card('shared:g1', undefined), originalId: 'g1', accountId: 'shared', isShared: true,
      addressBookIds: { 'shared:ab': true }, kind: 'group', name: { full: 'Shared Team' },
      members: { c1: true },
    };
    const emptyGroup: ContactCard = {
      ...card('g2', undefined), accountId: 'own', addressBookIds: { b1: true }, kind: 'group',
      name: { full: 'Empty' }, members: {},
    };

    expect(await exportContacts([alice, bob, carol, crossBookGroup, sharedGroup, emptyGroup])).toBe(true);

    const cards = parseVCard(await exported!.text());
    const byName = (name: string) => cards.find((c) => c.name?.full === name)!;
    expect(byName('Project').kind).toBe('group');
    expect(membersOfGroup(byName('Project'), cards).map((c) => c.name?.full)).toEqual(['Alice', 'Bob']);
    expect(Object.keys(byName('Project').members ?? {})).toContain('mailto:eve@example.com');
    expect(Object.keys(byName('Project').members ?? {})).toHaveLength(3);

    expect(byName('Shared Team').kind).toBe('group');
    expect(membersOfGroup(byName('Shared Team'), cards).map((c) => c.name?.full)).toEqual(['Carol']);

    expect(byName('Empty').kind).toBe('group');
    expect(membersOfGroup(byName('Empty'), cards)).toEqual([]);
  });

  it('gives distinct UIDs across accounts when bare and urn:uuid forms match, and omits unresolved card keys', async () => {
    let exported: Blob | undefined;
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { exported = blob as Blob; return 'blob:vcf'; });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const alice: ContactCard = { ...card('c1', undefined), accountId: 'own', uid: 'same', name: { full: 'Alice' } };
    const carol: ContactCard = {
      ...card('shared:c1', undefined), originalId: 'c1', accountId: 'shared', isShared: true,
      uid: 'urn:uuid:same', name: { full: 'Carol' },
    };
    const sharedGroup: ContactCard = {
      ...card('shared:g1', undefined), originalId: 'g1', accountId: 'shared', isShared: true,
      kind: 'group', name: { full: 'Shared Team' },
      members: { 'urn:uuid:same': true, 'missing-id': true, 'mailto:eve@example.com': true },
    };

    expect(await exportContacts([alice, carol, sharedGroup])).toBe(true);

    const cards = parseVCard(await exported!.text());
    const byName = (name: string) => cards.find((c) => c.name?.full === name)!;
    expect(byName('Alice').uid).not.toBe(byName('Carol').uid);
    expect(membersOfGroup(byName('Shared Team'), cards).map((c) => c.name?.full)).toEqual(['Carol']);
    expect(Object.keys(byName('Shared Team').members ?? {})).toContain('mailto:eve@example.com');
    expect(Object.keys(byName('Shared Team').members ?? {})).not.toContain('missing-id');
  });
});
