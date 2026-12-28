import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { FileNode } from '@/lib/jmap/types';
import { useAccountStore } from '../account-store';
import { useFileStore } from '../file-store';
import { forgetRegisteredLogins } from '@/lib/account-state-manager';

// Two logins whose files have the same ids, as Stalwart numbers them per account.

const node = (id: string, name: string, parentId: string | null = null): FileNode =>
  ({ id, name, parentId, blobId: `b-${id}`, type: 'text/plain', size: 1, created: '', modified: '' });
const folder = (id: string, name: string, parentId: string | null = null): FileNode =>
  ({ ...node(id, name, parentId), blobId: null, type: '' });

function drive(nodes: FileNode[]) {
  let list = nodes.map((n) => ({ ...n }));
  let next = 1;
  const writes: string[] = [];
  const create = (n: FileNode) => { list.push(n); return { ...n }; };
  const client = {
    writes,
    names: () => list.map((n) => `${n.parentId ?? ''}/${n.name}`),
    getCapabilities: () => ({}),
    probeFileNodeSupport: async () => true,
    getFilesAccountId: () => 'x',
    getSharedAccounts: () => [],
    listAllFileNodes: vi.fn(async () => list.map((n) => ({ ...n }))),
    uploadBlob: vi.fn(async () => ({ blobId: 'up', type: 'text/plain', size: 1 })),
    async createFileDirectory(name: string, parentId: string | null) { return create(folder(`m${next++}`, name, parentId)); },
    async createFileNode(name: string, _blob: string, _type: string, _size: number, parentId: string | null) {
      writes.push(`create ${name}`);
      return create(node(`m${next++}`, name, parentId));
    },
    async updateFileNode(id: string, patch: Partial<FileNode>) {
      writes.push(`update ${id}`);
      Object.assign(list.find((n) => n.id === id) ?? {}, patch);
    },
    async updateFileNodes(patches: Record<string, Partial<FileNode>>) {
      for (const [id, patch] of Object.entries(patches)) await client.updateFileNode(id, patch);
      return { updated: Object.keys(patches), notUpdated: {} };
    },
    async destroyFileNodes(ids: string[]) {
      writes.push(...ids.map((id) => `destroy ${id}`));
      list = list.filter((n) => !ids.includes(n.id) && !ids.includes(n.parentId ?? ''));
      return { destroyed: ids, notDestroyed: [] };
    },
    async copyFileNode(id: string, name: string, parentId: string | null) {
      writes.push(`copy ${id}`);
      return create(node(`m${next++}`, name, parentId));
    },
  };
  return client as typeof client & IJMAPClient;
}

const files = () => useFileStore.getState();
const shown = () => files().resources.map((r) => r.name);

async function open(client: IJMAPClient, login: string): Promise<void> {
  files().clearClient();
  files().initClient(client, login);
  await files().navigate(null);
}

/** A promise and what lets it go. */
function held(): { wait: Promise<void>; go: () => void } {
  let go!: () => void;
  const wait = new Promise<void>((resolve) => { go = resolve; });
  return { wait, go };
}

const accounts = (...ids: string[]) => useAccountStore.setState({ accounts: ids.map((id) => ({ id })) as never });

describe('Files of several logins', () => {
  let a: ReturnType<typeof drive>;
  let b: ReturnType<typeof drive>;

  beforeEach(() => {
    localStorage.clear();
    files().clearClient();
    useFileStore.setState({ clipboard: null, lastAction: null, uploadProgress: null, uploadAbortController: null });
    accounts('a@x', 'b@x');
    a = drive([folder('d', 'Docs'), node('c', 'offer.pdf')]);
    b = drive([folder('d', 'Customers'), node('c', 'salaries.xlsx')]);
  });

  it.each(['cutResources', 'copyResources'] as const)('%s in one login pastes nothing in another', async (pick) => {
    await open(a, 'a@x');
    files()[pick](['offer.pdf']);
    await open(b, 'b@x');
    await files().navigate('d', 'Customers');
    expect(await files().pasteResources()).toBe(false);
    expect(b.writes).toEqual([]);
  });

  it('what was cut pastes back in its own login after a visit to another', async () => {
    await open(a, 'a@x');
    files().cutResources(['offer.pdf']);
    await open(b, 'b@x');
    await open(a, 'a@x');
    await files().navigate('d', 'Docs');
    expect(await files().pasteResources()).toBe(true);
    expect(shown()).toEqual(['offer.pdf']);
    expect(files().clipboard).toBeNull();
  });

  it('Undo after a switch takes the delete back where it was done', async () => {
    await open(a, 'a@x');
    await files().trashResources(['offer.pdf']);
    const action = files().lastAction!;
    await open(b, 'b@x');
    expect(await files().undoLastAction(action)).toBe(true);
    expect(b.writes).toEqual([]);
    expect(a.names()).toContain('/offer.pdf');
    expect(shown()).toEqual(['Customers', 'salaries.xlsx']);
    // The same button once more has nothing left to take back.
    expect(await files().undoLastAction(action)).toBe(false);
  });

  it('a listing that answers after a switch is not shown', async () => {
    files().initClient(a, 'a@x');
    const gate = held();
    a.listAllFileNodes.mockImplementationOnce(async () => { await gate.wait; return [node('c', 'offer.pdf')]; });
    const late = files().navigate(null);
    await open(b, 'b@x');
    gate.go();
    await late;
    expect(shown()).toEqual(['Customers', 'salaries.xlsx']);
  });

  it('a folder that answers after another one was opened is not shown', async () => {
    await open(a, 'a@x');
    const gate = held();
    a.listAllFileNodes.mockImplementationOnce(async () => { await gate.wait; return [folder('d', 'Docs'), node('c', 'offer.pdf')]; });
    const late = files().navigate('d', 'Docs');
    await files().navigate(null);
    gate.go();
    await late;
    expect(files().currentParentId).toBeNull();
    expect(shown()).toEqual(['Docs', 'offer.pdf']);
  });

  it('attaching another login directly shows none of the first one\'s files', async () => {
    await open(a, 'a@x');
    files().initClient(b, 'b@x');
    expect(shown()).toEqual([]);
    expect(files().supportsFiles).toBeNull();
  });

  it('an upload that ends after a switch lands in its own login and leaves the other\'s upload on screen', async () => {
    await open(a, 'a@x');
    const gate = held();
    a.uploadBlob.mockImplementationOnce(async () => { await gate.wait; return { blobId: 'up', type: 'text/plain', size: 1 }; });
    const upload = files().uploadFiles([new File(['x'], 'new.txt')]);
    await vi.waitFor(() => expect(a.uploadBlob).toHaveBeenCalled());
    await open(b, 'b@x');
    const gateB = held();
    b.uploadBlob.mockImplementationOnce(async () => { await gateB.wait; return { blobId: 'up', type: 'text/plain', size: 1 }; });
    const uploadB = files().uploadFiles([new File(['y'], 'mine.txt')]);
    await vi.waitFor(() => expect(files().uploadProgress?.name).toBe('mine.txt'));
    gate.go();
    expect((await upload).uploaded).toBe(1);
    expect(a.names()).toContain('/new.txt');
    expect(b.names()).not.toContain('/new.txt');
    expect(files().uploadProgress?.name).toBe('mine.txt');
    gateB.go();
    await uploadB;
    expect(files().uploadProgress).toBeNull();
  });

  it('starred folders and recent files stay with their login', async () => {
    await open(a, 'a@x');
    files().toggleFavorite('/Docs');
    files().addRecentFile('offer.pdf', 'c');
    await open(b, 'b@x');
    expect(files().favorites).toEqual([]);
    expect(files().recentFiles).toEqual([]);
    files().addRecentFile('salaries.xlsx', 'c');
    await open(a, 'a@x');
    expect(files().favorites).toEqual(['/Docs']);
    expect(files().recentFiles.map((r) => r.name)).toEqual(['offer.pdf']);
  });

  it('takes over the one list an older version kept, each login its own part', async () => {
    localStorage.setItem('files-favorites', JSON.stringify(['/Customers', '/Docs']));
    localStorage.setItem('files-recent-files', JSON.stringify([
      { name: 'offer.pdf', id: 'c', timestamp: 2 }, { name: 'salaries.xlsx', id: 'c', timestamp: 1 },
    ]));
    await open(a, 'a@x');
    expect(files().favorites).toEqual(['/Docs']);
    expect(files().recentFiles.map((r) => r.name)).toEqual(['offer.pdf']);
    await open(b, 'b@x');
    expect(files().favorites).toEqual(['/Customers']);
    expect(files().recentFiles.map((r) => r.name)).toEqual(['salaries.xlsx']);
    expect(localStorage.getItem('files-favorites')).toBeNull();
    expect(localStorage.getItem('files-recent-files')).toBeNull();
  });

  it('with one login keeps the whole old list, a file renamed since too', async () => {
    accounts('a@x');
    localStorage.setItem('files-favorites', JSON.stringify(['/Docs']));
    localStorage.setItem('files-recent-files', JSON.stringify([{ name: 'draft.pdf', id: 'c', timestamp: 2 }]));
    await open(a, 'a@x');
    expect(files().favorites).toEqual(['/Docs']);
    expect(files().recentFiles.map((r) => r.name)).toEqual(['offer.pdf']);
  });

  it('a login that signs out takes its clipboard and Undo along', async () => {
    await open(a, 'a@x');
    await files().trashResources(['offer.pdf']);
    files().copyResources(['Docs']);
    await open(b, 'b@x');
    useAccountStore.getState().removeAccount('a@x', 'explicit');
    expect(files().clipboard).toBeNull();
    expect(files().lastAction).toBeNull();
  });

  it('a login that goes takes its files off the screen, another one leaves them', async () => {
    await open(a, 'a@x');
    expect(shown()).toContain('Docs');
    forgetRegisteredLogins('b@x');
    expect(shown()).toContain('Docs');
    forgetRegisteredLogins('a@x');
    expect(files()).toMatchObject({ resources: [], client: null, currentAccountId: null });
  });
});
