import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useFileStore, deletesToTrash, linkedPreviewResource, resourceServerRef, sharedFilesLocation } from '../file-store';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { FileNode } from '@/lib/jmap/types';
import { jmapError } from '@/lib/jmap/core/errors';
import { failedItem, fileErrorKind } from '@/lib/file-errors';
import { TRASH_LOCATION, parseTrashBatchName, trashBatchName } from '@/lib/files-trash';
import type { FolderHandle } from '@/lib/attachments/save-to-folder';
import { MIGRATED_BY_LOGIN_KEY, forgetFileLists } from '@/lib/files-login-lists';
import { setDownloadGuard } from '@/lib/download-guard';
import { fileHooks, clearAllHooks } from '@/lib/plugin-hooks';
import type { UploadConflict, UploadConflictChoice } from '@/lib/files-upload-conflicts';

// Minimal in-memory FileNode backend that models the JMAP hierarchy via
// parentId links (the behaviour issue #379 asks for).
function makeMockClient(initial: FileNode[] = []) {
  let nodes: FileNode[] = initial.map(n => ({ ...n }));
  let seq = 0;
  const now = () => new Date().toISOString();

  const client = {
    getCapabilities: () => ({}),
    probeFileNodeSupport: async () => true,
    getFilesAccountId: () => 'acct',
    async listAllFileNodes() {
      return nodes.map(n => ({ ...n }));
    },
    async listFileNodes(parentId: string | null) {
      return nodes.filter(n => (n.parentId ?? null) === parentId).map(n => ({ ...n }));
    },
    async getFileNodes(ids: string[] | null) {
      return (ids === null ? nodes : nodes.filter(n => ids.includes(n.id))).map(n => ({ ...n }));
    },
    async createFileDirectory(name: string, parentId: string | null) {
      // A real folder has no content blob (this is how Stalwart marks a container).
      const node: FileNode = { id: `n${++seq}`, parentId, name, type: '', blobId: null, size: 0, created: now(), modified: now() };
      nodes.push(node);
      return { ...node };
    },
    async createFileNode(name: string, blobId: string, type: string, size: number, parentId: string | null) {
      const node: FileNode = { id: `n${++seq}`, parentId, name, type, blobId, size, created: now(), modified: now() };
      nodes.push(node);
      return { ...node };
    },
    async updateFileNode(id: string, updates: Partial<Pick<FileNode, 'name' | 'parentId'>>) {
      const node = nodes.find(n => n.id === id);
      if (node) Object.assign(node, updates);
    },
    async updateFileNodes(updates: Record<string, Partial<Pick<FileNode, 'name' | 'parentId'>>>) {
      const updated: string[] = [];
      const notUpdated: Record<string, string> = {};
      for (const [id, patch] of Object.entries(updates)) {
        const node = nodes.find(n => n.id === id);
        if (!node) { notUpdated[id] = 'not found'; continue; }
        // Mirror Stalwart: a parentId must point at a real folder, i.e. a node
        // with no content blob. A blob-backed node (file or old "folder marker")
        // is not a container and is rejected.
        if (patch.parentId != null) {
          const parent = nodes.find(n => n.id === patch.parentId);
          if (!parent || parent.blobId != null) {
            notUpdated[id] = 'Parent ID does not exist or is not a folder.';
            continue;
          }
        }
        Object.assign(node, patch);
        updated.push(id);
      }
      return { updated, notUpdated };
    },
    async destroyFileNodes(ids: string[]) {
      // Emulate Stalwart's onDestroyRemoveChildren: removing a directory also
      // removes its whole subtree.
      const toRemove = new Set(ids);
      let grew = true;
      while (grew) {
        grew = false;
        for (const n of nodes) {
          if (n.parentId && toRemove.has(n.parentId) && !toRemove.has(n.id)) {
            toRemove.add(n.id);
            grew = true;
          }
        }
      }
      nodes = nodes.filter(n => !toRemove.has(n.id));
      return { destroyed: [...toRemove], notDestroyed: [] };
    },
    async copyFileNode(id: string, newName: string, parentId: string | null) {
      const original = nodes.find(n => n.id === id);
      if (!original) throw new Error('not found');
      return this.createFileNode(newName, original.blobId ?? '', original.type, original.size, parentId);
    },
    async uploadBlob(file: File) {
      return { blobId: `blob${++seq}`, type: file.type };
    },
    // test helper
    _nodes: () => nodes,
  };

  return client as unknown as IJMAPClient & { _nodes: () => FileNode[] };
}

const dir = (id: string, name: string, parentId: string | null): FileNode => ({
  id, parentId, name, type: 'd', blobId: null, size: 0, created: '', modified: '',
});
// An old build's "folder": a directory-typed node that is actually a blob-backed
// file, so the server won't let anything be parented under it.
const marker = (id: string, name: string, parentId: string | null): FileNode => ({
  id, parentId, name, type: 'd', blobId: `b-${id}`, size: 0, created: '', modified: '',
});
const file = (id: string, name: string, parentId: string | null): FileNode => ({
  id, parentId, name, type: 'text/plain', blobId: `b-${id}`, size: 10, created: '', modified: '',
});

describe('after a start from the local copy', () => {
  it('lists again when the real client takes over, and the error of asking the device goes', async () => {
    const local = makeMockClient([]);
    (local as unknown as { isOfflineOnly: () => boolean }).isOfflineOnly = () => true;
    local.listAllFileNodes = async () => { throw new Error('Not available offline'); };
    useFileStore.setState({ client: null, supportsFiles: null, resources: [], error: null, currentParentId: null, pathStack: [{ id: null, name: '' }] } as never);
    useFileStore.getState().initClient(local as unknown as IJMAPClient, 'acc');
    useFileStore.setState({ supportsFiles: true });
    await useFileStore.getState().navigate(null);
    expect(useFileStore.getState().error).toBeTruthy();

    const real = makeMockClient([{ id: 'f1', parentId: null, name: 'kept.txt', type: 'text/plain', blobId: 'b', size: 1, created: '', modified: '' }]);
    useFileStore.getState().initClient(real as unknown as IJMAPClient, 'acc');
    await vi.waitFor(() => expect(useFileStore.getState().resources.map((r) => r.name)).toEqual(['kept.txt']));
    expect(useFileStore.getState().error).toBeFalsy();
  });
});

describe('file-store hierarchy (issue #379)', () => {
  beforeEach(() => {
    localStorage.removeItem(MIGRATED_BY_LOGIN_KEY);
    useFileStore.setState({
      client: null,
      currentParentId: null,
      currentPath: '/',
      pathStack: [{ id: null, name: '' }],
      resources: [],
      selectedResources: new Set(),
      clipboard: null,
      lastAction: null,
    });
  });

  it('keeps the listing when refreshing the same folder fails, and starts empty in a new one', async () => {
    const client = makeMockClient([dir('stuff', 'Stuff', null), file('notes', 'Notes.md', null), file('inner', 'Inner.md', 'stuff')]);
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(null);
    expect(useFileStore.getState().resources.map(r => r.name).sort()).toEqual(['Notes.md', 'Stuff']);

    client.listAllFileNodes = async () => { throw new Error('offline'); };
    await useFileStore.getState().navigate(null);
    expect(useFileStore.getState().error).toBe('offline');
    expect(useFileStore.getState().resources.map(r => r.name).sort()).toEqual(['Notes.md', 'Stuff']);

    await useFileStore.getState().navigate('stuff', 'Stuff');
    expect(useFileStore.getState().error).toBe('offline');
    expect(useFileStore.getState().resources).toEqual([]);
  });

  it('lists only root-level nodes at the root, not the whole tree flattened', async () => {
    // Stuff > Nonsense > Notes.md / Other.md (the exact shape from the issue)
    const client = makeMockClient([
      dir('stuff', 'Stuff', null),
      dir('nonsense', 'Nonsense', 'stuff'),
      file('notes', 'Notes.md', 'nonsense'),
      file('other', 'Other.md', 'nonsense'),
    ]);
    useFileStore.getState().initClient(client);

    await useFileStore.getState().navigate(null);
    const names = useFileStore.getState().resources.map(r => r.name);
    expect(names).toEqual(['Stuff']);
  });

  it('navigates into a folder via parentId and shows its direct children', async () => {
    const client = makeMockClient([
      dir('stuff', 'Stuff', null),
      dir('nonsense', 'Nonsense', 'stuff'),
      file('notes', 'Notes.md', 'nonsense'),
      file('other', 'Other.md', 'nonsense'),
    ]);
    useFileStore.getState().initClient(client);

    await useFileStore.getState().navigate('stuff', 'Stuff');
    expect(useFileStore.getState().resources.map(r => r.name)).toEqual(['Nonsense']);

    await useFileStore.getState().navigate('nonsense', 'Nonsense');
    expect(useFileStore.getState().resources.map(r => r.name).sort()).toEqual(['Notes.md', 'Other.md']);
  });

  it('creates a directory as a child node with a plain name (no path encoding)', async () => {
    const client = makeMockClient([dir('stuff', 'Stuff', null)]);
    useFileStore.getState().initClient(client);

    await useFileStore.getState().navigate('stuff', 'Stuff');
    await useFileStore.getState().createDirectory('Nonsense');

    const created = client._nodes().find(n => n.name === 'Nonsense');
    expect(created).toBeDefined();
    expect(created!.parentId).toBe('stuff');
    expect(created!.name).toBe('Nonsense'); // not "Stuff/Nonsense"
  });

  it('uploads a file into the current folder as a child node', async () => {
    const client = makeMockClient([dir('stuff', 'Stuff', null)]);
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate('stuff', 'Stuff');

    await useFileStore.getState().uploadFile(new File(['hi'], 'Notes.md', { type: 'text/markdown' }));

    const uploaded = client._nodes().find(n => n.name === 'Notes.md');
    expect(uploaded!.parentId).toBe('stuff');
  });

  it('moves a node into a folder by reparenting (parentId), not by renaming', async () => {
    const client = makeMockClient([
      dir('b', 'B', null),
      file('f', 'f.txt', null),
    ]);
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(null);

    // Drag f.txt onto the B folder visible in the current (root) view.
    await useFileStore.getState().moveToFolder(['f.txt'], 'B');

    const moved = client._nodes().find(n => n.id === 'f')!;
    expect(moved.parentId).toBe('b');
    expect(moved.name).toBe('f.txt'); // name untouched
  });

  it('renames a node by changing only its name', async () => {
    const client = makeMockClient([dir('stuff', 'Stuff', null)]);
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(null);

    await useFileStore.getState().renameResource('Stuff', 'Things');
    const node = client._nodes().find(n => n.id === 'stuff')!;
    expect(node.name).toBe('Things');
    expect(node.parentId).toBeNull();
  });

  it('migrates legacy flat path-encoded nodes into the real hierarchy', async () => {
    const SEP = '∕';
    // Exactly the broken shape from issue #379: everything flat at the root
    // with the Unicode separator baked into the names.
    const client = makeMockClient([
      dir('stuff', 'Stuff', null),
      dir('nonsense', `Stuff${SEP}Nonsense`, null),
      file('notes', `Stuff${SEP}Nonsense${SEP}Notes.md`, null),
      file('other', `Stuff${SEP}Nonsense${SEP}Other.md`, null),
    ]);
    useFileStore.getState().initClient(client);

    const migrated = await useFileStore.getState().migrateLegacyFlatNodes();
    expect(migrated).toBe(true);

    const byId = Object.fromEntries(client._nodes().map(n => [n.id, n]));
    expect(byId.stuff).toMatchObject({ name: 'Stuff', parentId: null });
    expect(byId.nonsense).toMatchObject({ name: 'Nonsense', parentId: 'stuff' });
    expect(byId.notes).toMatchObject({ name: 'Notes.md', parentId: 'nonsense' });
    expect(byId.other).toMatchObject({ name: 'Other.md', parentId: 'nonsense' });

    // Browsing now reflects the real tree.
    await useFileStore.getState().navigate(null);
    expect(useFileStore.getState().resources.map(r => r.name)).toEqual(['Stuff']);
    await useFileStore.getState().navigate('nonsense', 'Nonsense');
    expect(useFileStore.getState().resources.map(r => r.name).sort()).toEqual(['Notes.md', 'Other.md']);
  });

  it('migrates legacy nodes that used a plain "/" separator (issue #379 data)', async () => {
    // A folder upload of a git checkout, stored flat with "/" in the names.
    const client = makeMockClient([
      dir('root', 'night-medieval-castle-lake', null),
      dir('branding', 'night-medieval-castle-lake/branding', null),
      dir('git', 'night-medieval-castle-lake/branding/.git', null),
      file('cfg', 'night-medieval-castle-lake/branding/.git/config', null),
      file('logo', 'kunden/logo.svg', null),
      dir('kunden', 'kunden', null),
    ]);
    useFileStore.getState().initClient(client);

    expect(await useFileStore.getState().migrateLegacyFlatNodes()).toBe(true);

    const byId = Object.fromEntries(client._nodes().map(n => [n.id, n]));
    expect(byId.root).toMatchObject({ name: 'night-medieval-castle-lake', parentId: null });
    expect(byId.branding).toMatchObject({ name: 'branding', parentId: 'root' });
    expect(byId.git).toMatchObject({ name: '.git', parentId: 'branding' });
    expect(byId.cfg).toMatchObject({ name: 'config', parentId: 'git' });
    expect(byId.logo).toMatchObject({ name: 'logo.svg', parentId: 'kunden' });

    await useFileStore.getState().navigate(null);
    expect(useFileStore.getState().resources.map(r => r.name).sort())
      .toEqual(['kunden', 'night-medieval-castle-lake']);
  });

  it('creates missing intermediate folders instead of reparenting under a non-folder', async () => {
    // The shape that produced "Parent ID does not exist or is not a folder" in
    // production (#379): flat files whose path prefixes have no real directory
    // node at all. The migration must materialize the folders, not skip them.
    const SEP = '∕';
    const client = makeMockClient([
      file('a', `Docs${SEP}report.pdf`, null),
      file('b', `Docs${SEP}Sub${SEP}notes.txt`, null),
    ]);
    useFileStore.getState().initClient(client);

    expect(await useFileStore.getState().migrateLegacyFlatNodes()).toBe(true);

    const nodes = client._nodes();
    const docs = nodes.find(n => n.name === 'Docs' && n.parentId === null);
    expect(docs?.blobId).toBeNull();
    const sub = nodes.find(n => n.name === 'Sub' && n.parentId === docs!.id);
    expect(sub?.blobId).toBeNull();

    const byId = Object.fromEntries(nodes.map(n => [n.id, n]));
    expect(byId.a).toMatchObject({ name: 'report.pdf', parentId: docs!.id });
    expect(byId.b).toMatchObject({ name: 'notes.txt', parentId: sub!.id });

    // No leftover separators anywhere.
    expect(nodes.some(n => n.name.includes(SEP))).toBe(false);
  });

  it('replaces legacy folder-marker files with real folders and reparents children', async () => {
    // Old builds stored folders as 0-byte directory-typed FILES (blobId set).
    // The server treats those as non-containers, which is the actual cause of
    // "Parent ID does not exist or is not a folder" (#379): the migration must
    // delete the markers and recreate real folders before reparenting.
    const SEP = '∕';
    const client = makeMockClient([
      marker('docs', 'Documents', null),
      file('a', `Documents${SEP}readme.txt`, null),
      file('b', `Documents${SEP}img${SEP}logo.png`, null),
    ]);
    useFileStore.getState().initClient(client);

    expect(await useFileStore.getState().migrateLegacyFlatNodes()).toBe(true);

    const nodes = client._nodes();
    // The marker file is gone, replaced by a real folder (no blob).
    expect(nodes.find(n => n.id === 'docs')).toBeUndefined();
    const docs = nodes.find(n => n.name === 'Documents' && n.parentId === null);
    expect(docs?.blobId).toBeNull();
    const img = nodes.find(n => n.name === 'img' && n.parentId === docs!.id);
    expect(img?.blobId).toBeNull();

    const byId = Object.fromEntries(nodes.map(n => [n.id, n]));
    expect(byId.a).toMatchObject({ name: 'readme.txt', parentId: docs!.id });
    expect(byId.b).toMatchObject({ name: 'logo.png', parentId: img!.id });
    expect(nodes.some(n => n.name.includes(SEP))).toBe(false);
  });

  it('handles a folder-marker whose own name is path-encoded', async () => {
    // A nested old "folder" was itself stored flat ("Docs∕Sub", type d + blob).
    // It is both legacy and a marker; it must be deleted (not reparented as a
    // file) and replaced by a real folder holding the child.
    const SEP = '∕';
    const client = makeMockClient([
      marker('docs', 'Docs', null),
      marker('sub', `Docs${SEP}Sub`, null),
      file('f', `Docs${SEP}Sub${SEP}file.txt`, null),
    ]);
    useFileStore.getState().initClient(client);

    expect(await useFileStore.getState().migrateLegacyFlatNodes()).toBe(true);

    const nodes = client._nodes();
    expect(nodes.find(n => n.id === 'docs')).toBeUndefined();
    expect(nodes.find(n => n.id === 'sub')).toBeUndefined();
    const docs = nodes.find(n => n.name === 'Docs' && n.parentId === null);
    const sub = nodes.find(n => n.name === 'Sub' && n.parentId === docs!.id);
    expect(sub?.blobId).toBeNull();
    expect(nodes.find(n => n.id === 'f')).toMatchObject({ name: 'file.txt', parentId: sub!.id });
    expect(nodes.some(n => n.name.includes(SEP))).toBe(false);
  });

  it('aborts and restores markers (no data loss) if the server cannot create real folders', async () => {
    const SEP = '∕';
    const client = makeMockClient([
      marker('docs', 'Documents', null),
      file('a', `Documents${SEP}readme.txt`, null),
    ]);
    // Simulate a broken/stale server: "folders" come back blob-backed (not real
    // containers). The migration must detect this and undo its marker rename.
    (client as unknown as { createFileDirectory: typeof client.createFileDirectory }).createFileDirectory =
      async (name: string, parentId: string | null) =>
        ({ id: 'bad', parentId, name, type: 'd', blobId: 'b-bad', size: 0, created: '', modified: '' });
    useFileStore.getState().initClient(client);

    expect(await useFileStore.getState().migrateLegacyFlatNodes()).toBe(false);

    const byId = Object.fromEntries(client._nodes().map(n => [n.id, n]));
    // Marker restored to its original name; content file untouched (still flat).
    expect(byId.docs).toMatchObject({ name: 'Documents' });
    expect(byId.a).toMatchObject({ name: `Documents${SEP}readme.txt`, parentId: null });
  });

  it('leaves a nested folder of the same name where it is and makes the top-level one', async () => {
    const client = makeMockClient([
      dir('archive', 'Archive', null),
      dir('nested', 'Docs', 'archive'),
      file('a', 'Docs/a.txt', null),
    ]);
    useFileStore.getState().initClient(client);
    expect(await useFileStore.getState().migrateLegacyFlatNodes()).toBe(true);

    const nodes = client._nodes();
    expect(nodes.find(n => n.id === 'nested')).toMatchObject({ name: 'Docs', parentId: 'archive' });
    const docs = nodes.find(n => n.name === 'Docs' && n.parentId === null);
    expect(docs?.blobId).toBeNull();
    expect(nodes.find(n => n.id === 'a')).toMatchObject({ name: 'a.txt', parentId: docs!.id });
  });

  it('keeps the marker of a folder it could not create, and makes the folder on the next visit', async () => {
    const client = makeMockClient([marker('photos', 'Photos 100%', null), marker('docs', 'Docs', null)]);
    const { createFileDirectory, updateFileNode } = client;
    client.createFileDirectory = async (name, parentId) => {
      if (name !== 'Docs') throw new Error('over quota');
      return createFileDirectory(name, parentId);
    };
    useFileStore.getState().initClient(client);
    expect(await useFileStore.getState().migrateLegacyFlatNodes()).toBe(true);
    expect(client._nodes().find(n => n.id === 'photos')).toMatchObject({ name: 'Photos 100%' });
    expect(client._nodes().find(n => n.id === 'docs')).toBeUndefined();

    // Nor is the name lost when giving it back fails as well.
    client.updateFileNode = async (id, updates) => {
      if (updates.name === 'Photos 100%') throw new Error('offline');
      return updateFileNode(id, updates);
    };
    await useFileStore.getState().migrateLegacyFlatNodes();
    expect(client._nodes().find(n => n.id === 'photos')).toBeDefined();

    Object.assign(client, { createFileDirectory, updateFileNode });
    expect(await useFileStore.getState().migrateLegacyFlatNodes()).toBe(true);
    const nodes = client._nodes();
    expect(nodes.find(n => n.id === 'photos')).toBeUndefined();
    expect(nodes.find(n => n.name === 'Photos 100%')?.blobId).toBeNull();
  });

  it('leaves names with a slash of the user alone, and does not run again once it is done', async () => {
    const client = makeMockClient([file('wide', 'AC／DC.mp3', null), file('fraction', '1⁄2.txt', null)]);
    useFileStore.getState().initClient(client, 'migrated-login');
    try {
      expect(await useFileStore.getState().migrateLegacyFlatNodes()).toBe(false);
      await client.createFileNode('3∕4.txt', 'b', 'text/plain', 1, null);
      expect(await useFileStore.getState().migrateLegacyFlatNodes()).toBe(false);
      expect(client._nodes().map(n => [n.name, n.parentId])).toEqual([['AC／DC.mp3', null], ['1⁄2.txt', null], ['3∕4.txt', null]]);
    } finally {
      forgetFileLists('migrated-login');
      useFileStore.setState({ currentAccountId: null });
    }
  });

  it('migration is a no-op when no legacy nodes exist', async () => {
    const client = makeMockClient([dir('a', 'A', null), file('f', 'f.txt', 'a')]);
    useFileStore.getState().initClient(client);
    expect(await useFileStore.getState().migrateLegacyFlatNodes()).toBe(false);
  });

  it('deletes a folder and the server removes its subtree', async () => {
    const client = makeMockClient([
      dir('stuff', 'Stuff', null),
      dir('nonsense', 'Nonsense', 'stuff'),
      file('notes', 'Notes.md', 'nonsense'),
    ]);
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(null);

    await useFileStore.getState().deleteResource('Stuff');
    expect(client._nodes()).toHaveLength(0);
  });
});

describe('file-store modification date (issue #700)', () => {
  beforeEach(() => {
    useFileStore.setState({
      client: null,
      currentParentId: null,
      currentPath: '/',
      pathStack: [{ id: null, name: '' }],
      resources: [],
      selectedResources: new Set(),
      clipboard: null,
      lastAction: null,
    });
  });

  it('shows the server-maintained `modified` date, not `created`', async () => {
    // Stalwart names the property `modified` (draft-ietf-jmap-filenode); there
    // is no `updated`. Asking for the wrong name used to leave lastModified
    // pinned to the creation date, so replacing a file looked unmodified.
    const client = makeMockClient([
      { ...file('notes', 'Notes.md', null), created: '2025-01-01T00:00:00Z', modified: '2026-07-30T12:00:00Z' },
    ]);
    useFileStore.getState().initClient(client);

    await useFileStore.getState().navigate(null);
    expect(useFileStore.getState().resources[0].lastModified).toBe('2026-07-30T12:00:00Z');
  });

  it('falls back to `created` when the server sends no `modified`', async () => {
    const client = makeMockClient([
      { ...file('notes', 'Notes.md', null), created: '2025-01-01T00:00:00Z', modified: '' },
    ]);
    useFileStore.getState().initClient(client);

    await useFileStore.getState().navigate(null);
    expect(useFileStore.getState().resources[0].lastModified).toBe('2025-01-01T00:00:00Z');
  });
});

describe('file-store "Shared with me"', () => {
  const NO_RIGHTS = { mayRead: false, mayAddChildren: false, mayRename: false, mayDelete: false, mayModifyContent: false, mayShare: false };
  const READ = { ...NO_RIGHTS, mayRead: true };
  const T = '2026-09-01T08:00:00Z';

  // Another user's nodes as listAllFileNodesAcrossAccounts hands them over.
  const shared = (id: string, name: string, parentId: string | null, blobId: string | null = null, owner = 'owner'): FileNode => ({
    id: `${owner}:${id}`, parentId: parentId && `${owner}:${parentId}`, name, type: blobId ? 'text/plain' : '', blobId, size: blobId ? 3 : 0,
    created: T, modified: T, myRights: READ, isShared: true, accountId: owner, accountName: owner === 'owner' ? 'Owner' : 'Other',
  });
  // Stalwart 1.0's ancestors of a shared node: no dates, no rights.
  const placeholder = (id: string, name: string, parentId: string | null): FileNode => ({
    ...shared(id, name, parentId), created: null as unknown as string, modified: null as unknown as string,
    myRights: NO_RIGHTS, discoverableOnly: true,
  });

  function withSharedDrive(nodes: FileNode[]) {
    const client = makeMockClient([]);
    Object.assign(client, { listAllFileNodesAcrossAccounts: async () => nodes.map(n => ({ ...n })) });
    return client;
  }

  beforeEach(() => {
    useFileStore.setState({
      client: null,
      currentParentId: null,
      currentPath: '/',
      pathStack: [{ id: null, name: '' }],
      resources: [],
      sharedRoots: [],
    });
  });

  it('shows the shared folder as the root, not the owner\'s folders above it, on Stalwart 1.0', async () => {
    useFileStore.getState().initClient(withSharedDrive([
      placeholder('docs', 'Documents', null),
      placeholder('projects', 'Projects', 'docs'),
      shared('x', 'Project X', 'projects'),
      shared('report', 'report.txt', 'x', 'b1'),
      // A subfolder the owner took back, with something below it still shared.
      placeholder('private', 'Private', 'x'),
      shared('deep', 'Deep', 'private'),
    ]));

    await useFileStore.getState().loadSharedRoots();
    expect(useFileStore.getState().sharedRoots.map(r => r.name)).toEqual(['Deep', 'Project X']);

    await useFileStore.getState().navigate('owner:x', 'Project X');
    expect(useFileStore.getState().resources.map(r => r.name)).toEqual(['report.txt']);
    // The folder tree leaves the owner's folders out too.
    expect(useFileStore.getState().allFolders.map(f => f.name).sort()).toEqual(['Deep', 'Project X']);
  });

  it('keeps a child that reports no rights but has dates', async () => {
    useFileStore.getState().initClient(withSharedDrive([
      // A listing that leaves the owner's folders above a share out.
      shared('f', 'Shared', 'unlisted'),
      { ...shared('old', 'old.txt', 'f', 'b1'), myRights: NO_RIGHTS },
    ]));

    await useFileStore.getState().loadSharedRoots();
    expect(useFileStore.getState().sharedRoots.map(r => r.name)).toEqual(['Shared']);

    await useFileStore.getState().navigate('owner:f', 'Shared');
    expect(useFileStore.getState().resources.map(r => r.name)).toEqual(['old.txt']);
  });

  // Owner's drive on Stalwart 1.0: a file shared on its own below a folder
  // that isn't shared, one at the top, and a shared folder; plus another
  // owner's file.
  const drive10 = () => [
    placeholder('docs', 'Documents', null),
    shared('plan', 'plan.pdf', 'docs', 'b1'),
    shared('notes', 'notes.txt', null, 'b2'),
    shared('x', 'Project X', null),
    shared('sub', 'Sub', 'x'),
    shared('report', 'report.txt', 'sub', 'b3'),
    shared('theirs', 'theirs.txt', null, 'b4', 'other'),
  ];

  it('lists files shared on their own on their owner\'s page, on Stalwart 1.0', async () => {
    const client = withSharedDrive(drive10());
    useFileStore.getState().initClient(client);

    await useFileStore.getState().loadSharedRoots();
    expect(useFileStore.getState().sharedRoots.map(r => r.name)).toEqual(['Project X', 'notes.txt', 'plan.pdf', 'theirs.txt']);

    // Opened from wherever the user was, the page sits right below Home.
    useFileStore.setState({ pathStack: [{ id: null, name: '' }, { id: 'mine', name: 'Mine' }] });
    await useFileStore.getState().navigate(sharedFilesLocation('owner'), 'Files from Owner');
    const state = useFileStore.getState();
    expect(state.resources.map(r => r.name)).toEqual(['notes.txt', 'plan.pdf']);
    expect(state.resources[0]).toMatchObject({ id: 'owner:notes', blobId: 'b2', isShared: true, ownerAccountId: 'owner' });
    expect(state.currentPath).toBe('/Files from Owner');
    expect(state.pathStack.map(s => s.id)).toEqual([null, 'owner:*']);
  });

  it('lists a file shared on its own on its owner\'s page when the listing leaves the folder above it out', async () => {
    useFileStore.getState().initClient(withSharedDrive([shared('plan', 'plan.pdf', 'unlisted', 'b1')]));

    await useFileStore.getState().loadSharedRoots();
    expect(useFileStore.getState().sharedRoots.map(r => r.name)).toEqual(['plan.pdf']);
    await useFileStore.getState().navigate(sharedFilesLocation('owner'), 'Files from Owner');
    expect(useFileStore.getState().resources.map(r => r.name)).toEqual(['plan.pdf']);
  });

  it('numbers same-named files from different folders on a shared-files page, so each row can be opened', async () => {
    const client = withSharedDrive([
      placeholder('a', 'A', null),
      placeholder('b', 'B', null),
      shared('p1', 'plan.pdf', 'a', 'b1'),
      shared('p2', 'plan.pdf', 'b', 'b2'),
    ]);
    const fetched: string[] = [];
    Object.assign(client, {
      fetchBlob: async (blobId: string) => { fetched.push(blobId); return new Blob(['%PDF']); },
    });
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(sharedFilesLocation('owner'), 'Files from Owner');

    const rows = useFileStore.getState().resources;
    expect(rows.map(r => [r.name, r.serverName, r.id])).toEqual([
      ['plan.pdf', 'plan.pdf', 'owner:p1'],
      ['plan (1).pdf', 'plan.pdf', 'owner:p2'],
    ]);
    // Actions find a row by its name.
    await useFileStore.getState().getImageUrl('plan (1).pdf');
    expect(fetched).toEqual(['b2']);

    // A search hit's link names the file by id, and gets that row, not the
    // first one called plan.pdf; the page's own permalink names it as listed.
    expect(linkedPreviewResource(rows, { name: 'plan.pdf', sharedId: 'owner:p2' }, 'owner:*')?.id).toBe('owner:p2');
    expect(linkedPreviewResource(rows, { name: 'plan (1).pdf', sharedId: 'owner:*' }, 'owner:*')?.id).toBe('owner:p2');
    // The page isn't listed yet: nothing to open.
    expect(linkedPreviewResource([], { name: 'plan.pdf', sharedId: 'owner:p2' }, 'owner:*')).toBeUndefined();
  });

  it('gives a file listed under a number its own name back when a rename is undone', async () => {
    const client = withSharedDrive([shared('p1', 'plan.pdf', 'a', 'b1'), shared('p2', 'plan.pdf', 'b', 'b2')]);
    const updateFileNode = vi.fn(async () => {});
    Object.assign(client, { updateFileNode });
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(sharedFilesLocation('owner'), 'Files from Owner');
    await useFileStore.getState().renameResource('plan (1).pdf', 'budget.pdf');
    await useFileStore.getState().undoLastAction();
    expect(updateFileNode.mock.calls).toEqual([['owner:p2', { name: 'budget.pdf' }], ['owner:p2', { name: 'plan.pdf' }]]);
  });

  it('moves files cut on their owner\'s page back to their own folders on undo, not to the page', async () => {
    const client = withSharedDrive(drive10());
    const moves: Array<[string, unknown]> = [];
    Object.assign(client, { updateFileNode: async (id: string, updates: unknown) => { moves.push([id, updates]); } });
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(sharedFilesLocation('owner'), 'Files from Owner');

    useFileStore.getState().cutResources(['plan.pdf', 'notes.txt']);
    await useFileStore.getState().navigate('owner:x', 'Project X');
    await useFileStore.getState().pasteResources();
    await useFileStore.getState().undoLastAction();

    expect(moves).toEqual([
      ['owner:plan', { parentId: 'owner:x' }],
      ['owner:notes', { parentId: 'owner:x' }],
      // The folder the user can't open, and the top of the owner's drive -
      // "owner:*" names no folder (the server got parentId "*").
      ['owner:plan', { parentId: 'owner:docs' }],
      ['owner:notes', { parentId: null }],
    ]);
  });

  it('refuses to add anything to a shared-files page', async () => {
    const client = withSharedDrive(drive10());
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(sharedFilesLocation('owner'), 'Files from Owner');
    const store = useFileStore.getState();
    const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => fileErrorKind(error));

    expect(await refusal(store.createDirectory('New'))).toBe('forbidden');
    expect(await refusal(store.createFile('a.txt'))).toBe('forbidden');
    expect(await refusal(store.uploadFiles([new File(['x'], 'a.txt')]))).toBe('forbidden');
    expect(await refusal(store.uploadFolder([new File(['x'], 'a.txt')]))).toBe('forbidden');
    expect(await refusal(store.duplicateResource('notes.txt'))).toBe('forbidden');
    useFileStore.setState({ clipboard: { login: useFileStore.getState().currentAccountId, mode: 'copy', ids: ['owner:plan'], names: ['plan.pdf'], serverNames: ['plan.pdf'], sourceParentId: null, sourcePath: '/', files: [] } });
    expect(await refusal(useFileStore.getState().pasteResources())).toBe('forbidden');
    expect(client._nodes()).toEqual([]);
  });

  it('asks about a name taken in a shared folder that files are dropped on', async () => {
    const client = withSharedDrive([shared('x', 'Project X', null), shared('d', 'Docs', 'x'), shared('r', 'report.txt', 'd', 'b1')]);
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate('owner:x', 'Project X');
    const resolveConflicts = vi.fn(async () => null);
    const report = await useFileStore.getState().uploadFiles([new File(['x'], 'report.txt')], { resolveConflicts, into: { id: 'owner:d', name: 'Docs' } });
    expect(resolveConflicts).toHaveBeenCalledWith([{ name: 'report.txt', kind: 'file' }]);
    expect(report.canceled).toBe(true);
  });

  it('opens a shared node where it is listed', async () => {
    useFileStore.getState().initClient(withSharedDrive(drive10()));
    const name = (owner: string) => `Files from ${owner}`;
    const open = async (id: string) => {
      const opened = await useFileStore.getState().openSharedNode(id, name);
      const state = useFileStore.getState();
      return { opened, parent: state.currentParentId, path: state.currentPath, listed: state.resources.map(r => r.name) };
    };

    // A file in a shared folder: that folder, with the trail from the shared root.
    expect(await open('owner:report')).toEqual({ opened: true, parent: 'owner:sub', path: '/Project X/Sub', listed: ['report.txt'] });
    // A folder opens itself.
    expect(await open('owner:x')).toEqual({ opened: true, parent: 'owner:x', path: '/Project X', listed: ['Sub'] });
    // A file shared on its own, below a placeholder or at the top: its
    // owner's page.
    expect(await open('owner:plan')).toEqual({ opened: true, parent: 'owner:*', path: '/Files from Owner', listed: ['notes.txt', 'plan.pdf'] });
    expect(await open('other:theirs')).toEqual({ opened: true, parent: 'other:*', path: '/Files from Other', listed: ['theirs.txt'] });
    expect(await open(sharedFilesLocation('owner'))).toMatchObject({ opened: true, parent: 'owner:*' });

    // Gone, a placeholder, or not shared at all.
    for (const id of ['owner:gone', 'owner:docs', sharedFilesLocation('nobody')]) {
      expect(await useFileStore.getState().openSharedNode(id, name)).toBe(false);
    }
    expect(useFileStore.getState().currentParentId).toBe(sharedFilesLocation('owner'));

    // A listing that leaves the unshared folder above the file out altogether.
    useFileStore.getState().initClient(withSharedDrive([shared('plan', 'plan.pdf', 'unlisted', 'b1')]));
    expect(await open('owner:plan')).toEqual({ opened: true, parent: 'owner:*', path: '/Files from Owner', listed: ['plan.pdf'] });
  });

  it('reads and downloads a file from its owner\'s account', async () => {
    const client = withSharedDrive([shared('x', 'Project X', null), shared('r', 'report.txt', 'x', 'b1')]);
    const fetchBlob = vi.fn(async (..._args: unknown[]) => new Blob(['x']));
    const downloadBlob = vi.fn(async (..._args: unknown[]) => {});
    Object.assign(client, { fetchBlob, downloadBlob });
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate('owner:x', 'Project X');
    await useFileStore.getState().getImageUrl('report.txt');
    await useFileStore.getState().getFileContent('report.txt');
    await useFileStore.getState().downloadResource('report.txt');
    await useFileStore.getState().downloadNode('owner:r');
    expect([...fetchBlob.mock.calls, ...downloadBlob.mock.calls].map((call) => call[3])).toEqual(['owner', 'owner', 'owner', 'owner']);
  });

  it('reveals a file shared on its own on its owner\'s page, under the name it is listed by', async () => {
    const client = withSharedDrive([shared('p1', 'plan.pdf', 'a', 'b1'), shared('p2', 'plan.pdf', 'b', 'b2')]);
    // One of the same name at the top of the own drive.
    client.listAllFileNodes = async () => [file('own', 'plan.pdf', null)];
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(null);
    expect(await useFileStore.getState().revealNode('owner:p2', (owner) => `Files from ${owner}`)).toBe('plan (1).pdf');
    const { currentParentId, currentPath, resources, selectedResources } = useFileStore.getState();
    expect([currentParentId, currentPath, [...selectedResources]]).toEqual(['owner:*', '/Files from Owner', ['plan (1).pdf']]);
    expect(resources.find((r) => r.name === 'plan (1).pdf')?.id).toBe('owner:p2');
  });
});

describe('file-store paste', () => {
  beforeEach(() => {
    useFileStore.setState({
      client: null,
      currentParentId: null,
      currentPath: '/',
      pathStack: [{ id: null, name: '' }],
      resources: [],
      selectedResources: new Set(),
      clipboard: null,
      lastAction: null,
    });
  });

  it('hands every copy of one paste the same listings, so each tree is read once', async () => {
    const client = makeMockClient([dir('docs', 'Docs', null), file('a', 'a.txt', null), file('b', 'b.txt', null)]);
    const copyFileNode = client.copyFileNode.bind(client);
    const listingsSeen: unknown[] = [];
    Object.assign(client, {
      copyFileNode: async (id: string, name: string, parentId: string | null, listings?: unknown) => {
        listingsSeen.push(listings);
        return copyFileNode(id, name, parentId);
      },
    });
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(null);

    useFileStore.getState().copyResources(['a.txt', 'b.txt']);
    await useFileStore.getState().navigate('docs', 'Docs');
    await useFileStore.getState().pasteResources();

    expect(listingsSeen).toHaveLength(2);
    expect(listingsSeen[0]).toBeInstanceOf(Map);
    expect(listingsSeen[1]).toBe(listingsSeen[0]);
  });
});

describe('file-store symlinks (Stalwart 1.0)', () => {
  // A 1.0 symlink: no blob, size or type, like a folder, but nodeType says so.
  const link = (id: string, name: string, parentId: string | null): FileNode => ({
    id, parentId, name, nodeType: 'symlink', type: null as unknown as string, blobId: null, size: null as unknown as number,
    created: '2026-09-01T08:00:00Z', modified: '2026-09-01T08:00:00Z',
  });

  beforeEach(() => {
    useFileStore.setState({
      client: null,
      currentParentId: null,
      currentPath: '/',
      pathStack: [{ id: null, name: '' }],
      resources: [],
      selectedResources: new Set(),
      clipboard: null,
      lastAction: null,
    });
  });

  it('lists a symlink as its own kind of row, not as a folder', async () => {
    const client = makeMockClient([dir('docs', 'Docs', null), link('l', 'latest', null)]);
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(null);

    expect(useFileStore.getState().resources.find(r => r.name === 'latest'))
      .toMatchObject({ isDirectory: false, isSymlink: true, contentType: '' });
    expect(useFileStore.getState().resources.find(r => r.name === 'Docs'))
      .toMatchObject({ isDirectory: true, isSymlink: false });

    // A path through it doesn't resolve to a folder.
    await useFileStore.getState().navigateByPath('/latest');
    expect(useFileStore.getState().currentPath).toBe('/');
  });

  it('keeps symlinks out of copies and duplicates', async () => {
    const client = makeMockClient([file('f', 'a.txt', null), link('l', 'latest', null)]);
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(null);

    useFileStore.getState().copyResources(['a.txt', 'latest']);
    expect(useFileStore.getState().clipboard).toMatchObject({ mode: 'copy', ids: ['f'], names: ['a.txt'] });

    await useFileStore.getState().duplicateResource('latest');
    expect(client._nodes()).toHaveLength(2);
  });

  it('empties the clipboard when only symlinks are copied, so an earlier cut is not pasted', async () => {
    const client = makeMockClient([dir('docs', 'Docs', null), file('f', 'a.txt', null), link('l', 'latest', null)]);
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(null);

    useFileStore.getState().cutResources(['a.txt']);
    useFileStore.getState().copyResources(['latest']);
    expect(useFileStore.getState().clipboard).toBeNull();

    await useFileStore.getState().navigate('docs', 'Docs');
    await useFileStore.getState().pasteResources();
    expect(client._nodes().find(n => n.id === 'f')?.parentId).toBeNull();
  });
});

describe('file-store upload batches', () => {
  // A file dropped as part of a folder carries its path inside it.
  const inFolder = (path: string) => {
    const file = new File(['x'], path.split('/').pop()!, { type: 'text/plain' });
    Object.defineProperty(file, 'webkitRelativePath', { value: path });
    return file;
  };

  beforeEach(() => {
    useFileStore.setState({
      client: null,
      currentParentId: null,
      currentPath: '/',
      pathStack: [{ id: null, name: '' }],
      resources: [],
      selectedResources: new Set(),
      clipboard: null,
      lastAction: null,
    });
  });

  it('goes on past a file the server refuses and reports it at the end', async () => {
    const client = makeMockClient([]);
    const createFileNode = client.createFileNode.bind(client);
    Object.assign(client, {
      createFileNode: async (name: string, ...rest: [string, string, number, string | null]) => {
        if (name === 'b.txt') {
          // 1.0 once an administrator has set maxFiles.
          throw jmapError('There are too many files, please delete some before adding a new one.', { type: 'overQuota' });
        }
        return createFileNode(name, ...rest);
      },
    });
    useFileStore.getState().initClient(client);

    const report = await useFileStore.getState().uploadFiles(
      ['a.txt', 'b.txt', 'c.txt'].map(n => new File(['x'], n, { type: 'text/plain' })),
    );

    expect(report.uploaded).toBe(2);
    expect(report.failed.map(f => f.name)).toEqual(['b.txt']);
    expect(fileErrorKind(report.failed[0].error)).toBe('overQuota');
    expect(client._nodes().map(n => n.name)).toEqual(['a.txt', 'c.txt']);
  });

  it('skips the files of a folder it could not create instead of putting them in the upload\'s folder', async () => {
    const client = makeMockClient([dir('here', 'Here', null)]);
    const createFileDirectory = client.createFileDirectory.bind(client);
    Object.assign(client, {
      createFileDirectory: async (name: string, parentId: string | null) => {
        if (name === 'Locked') {
          throw jmapError('You are not allowed to create file nodes in this folder.', { type: 'forbidden' });
        }
        return createFileDirectory(name, parentId);
      },
    });
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate('here', 'Here');

    const report = await useFileStore.getState().uploadFolder([
      inFolder('Photos/a.jpg'),
      inFolder('Photos/Locked/b.jpg'),
      inFolder('Photos/Locked/Inner/c.jpg'),
    ]);

    expect(report.uploaded).toBe(1);
    expect(report.failed.map(f => f.name)).toEqual(['Photos/Locked/b.jpg', 'Photos/Locked/Inner/c.jpg']);
    expect(report.failed.every(f => fileErrorKind(f.error) === 'forbidden')).toBe(true);

    const nodes = client._nodes();
    const photos = nodes.find(n => n.name === 'Photos')!;
    expect(nodes.filter(n => n.parentId === 'here').map(n => n.name)).toEqual(['Photos']);
    expect(nodes.filter(n => n.parentId === photos.id).map(n => n.name)).toEqual(['a.jpg']);
  });

  it('leaves out what would sit deeper than maxFileNodeDepth (Stalwart 1.0)', async () => {
    // Uploading into Stuff/Nonsense, level 2, with a limit of 4 levels.
    const client = makeMockClient([dir('stuff', 'Stuff', null), dir('nonsense', 'Nonsense', 'stuff')]);
    Object.assign(client, { getMaxFileNodeDepth: () => 4 });
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate('stuff', 'Stuff');
    await useFileStore.getState().navigate('nonsense', 'Nonsense');

    const report = await useFileStore.getState().uploadFolder([
      inFolder('Up/a.txt'),
      inFolder('Up/Deep/b.txt'),
      inFolder('Up/Deep/Deeper/c.txt'),
    ]);

    expect(report.uploaded).toBe(1);
    expect(report.failed.map(f => f.name)).toEqual(['Up/Deep/b.txt', 'Up/Deep/Deeper/c.txt']);
    expect(report.failed.every(f => fileErrorKind(f.error) === 'tooDeep')).toBe(true);
    expect(client._nodes().map(n => n.name)).toEqual(['Stuff', 'Nonsense', 'Up', 'Deep', 'a.txt']);
  });

  it('has no depth to check when the server sets none', async () => {
    const client = makeMockClient([dir('stuff', 'Stuff', null), dir('nonsense', 'Nonsense', 'stuff')]);
    Object.assign(client, { getMaxFileNodeDepth: () => null });
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate('nonsense', 'Nonsense');

    const report = await useFileStore.getState().uploadFolder([inFolder('Up/Deep/Deeper/c.txt')]);
    expect(report).toEqual({ uploaded: 1, failed: [], canceled: false });
  });
});

describe('resourceServerRef (issue #1094)', () => {
  it('splits a node of a shared account into its owner account and bare id', () => {
    // The WOPI editor used to send "d:b" with the user's own account, and
    // FileNode/get answered notFound.
    expect(resourceServerRef({ id: 'd:b', ownerAccountId: 'd' })).toEqual({ accountId: 'd', id: 'b' });
  });

  it('keeps own nodes as they are', () => {
    expect(resourceServerRef({ id: 'b', ownerAccountId: 'c' })).toEqual({ accountId: 'c', id: 'b' });
    expect(resourceServerRef({ id: 'b' })).toEqual({ accountId: undefined, id: 'b' });
  });
});

describe('file-store folder tree and moves', () => {
  beforeEach(() => {
    useFileStore.setState({
      client: null,
      currentParentId: null,
      currentPath: '/',
      pathStack: [{ id: null, name: '' }],
      resources: [],
      allFolders: [],
      selectedResources: new Set(),
      clipboard: null,
      lastAction: null,
    });
  });

  describe('breadcrumb trail', () => {
    const tree = () => makeMockClient([
      dir('docs', 'Documents', null),
      dir('photos', 'Photos', null),
      dir('trips', 'Trips', 'photos'),
      dir('trash', '.Trash', null),
    ]);
    const trail = () => useFileStore.getState().pathStack.map(s => s.name);

    it('follows the real ancestors when a folder is picked in the tree, not the folder open before', async () => {
      useFileStore.getState().initClient(tree());
      await useFileStore.getState().navigate(null);
      await useFileStore.getState().navigate('docs', 'Documents');
      await useFileStore.getState().navigate('trips', 'Trips');
      expect(useFileStore.getState().currentPath).toBe('/Photos/Trips');
      expect(trail()).toEqual(['', 'Photos', 'Trips']);

      // Alt+Up goes to the real parent.
      await useFileStore.getState().navigateUp();
      expect(useFileStore.getState().currentParentId).toBe('photos');
      expect(useFileStore.getState().currentPath).toBe('/Photos');
    });

    it('leaves the Trash out of the trail of a folder opened from it', async () => {
      useFileStore.getState().initClient(tree());
      await useFileStore.getState().navigate(null);
      await useFileStore.getState().navigate(TRASH_LOCATION, '.Trash');
      await useFileStore.getState().navigate('photos', 'Photos');
      expect(useFileStore.getState().currentPath).toBe('/Photos');
      expect(trail()).toEqual(['', 'Photos']);
    });

    it('sets the full trail once the listing arrives, when the folder list was not loaded yet', async () => {
      useFileStore.getState().initClient(tree());
      await useFileStore.getState().navigate('trips', 'Trips');
      expect(useFileStore.getState().currentPath).toBe('/Photos/Trips');
      expect(useFileStore.getState().pathStack.map(s => s.id)).toEqual([null, 'photos', 'trips']);
    });
  });

  it('keeps every folder from the listing for the tree, at any depth', async () => {
    const client = makeMockClient([
      dir('a', 'A', null),
      dir('b', 'B', 'a'),
      file('f', 'f.txt', 'b'),
    ]);
    useFileStore.getState().initClient(client);

    await useFileStore.getState().navigate(null);
    expect(useFileStore.getState().allFolders.map(f => f.id).sort()).toEqual(['a', 'b']);
  });

  it('moves items into any folder by id and records the move for undo', async () => {
    const client = makeMockClient([
      dir('a', 'A', null),
      dir('b', 'B', 'a'),
      file('f', 'f.txt', null),
    ]);
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(null);

    await useFileStore.getState().moveToFolderId(['f.txt'], 'b');
    expect(client._nodes().find(n => n.id === 'f')!.parentId).toBe('b');

    await useFileStore.getState().undoLastAction();
    expect(client._nodes().find(n => n.id === 'f')!.parentId).toBeNull();
  });

  it.each([
    ['moved', () => useFileStore.getState().moveToFolderId(['one.txt', 'two.txt'], 'x')],
    ['pasted', async () => {
      useFileStore.getState().cutResources(['one.txt', 'two.txt']);
      await useFileStore.getState().navigate('x', 'X');
      await useFileStore.getState().pasteResources();
    }],
  ])('names the item the server refused, and lets the ones %s before it be undone', async (_how, act) => {
    const client = makeMockClient([dir('x', 'X', null), file('1', 'one.txt', null), file('2', 'two.txt', null)]);
    const update = client.updateFileNode.bind(client);
    client.updateFileNode = async (id, updates) => {
      if (id === '2') throw jmapError('no', { type: 'forbidden' });
      await update(id, updates);
    };
    useFileStore.setState({ clipboard: null, lastAction: null });
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(null);

    const error = await Promise.resolve(act()).then(() => null, (e: unknown) => e);
    expect([failedItem(error), fileErrorKind(error)]).toEqual(['two.txt', 'forbidden']);
    const { currentParentId, resources, clipboard } = useFileStore.getState();
    expect(resources.map((r) => r.name)).toEqual(currentParentId === 'x' ? ['one.txt'] : ['X', 'two.txt']);
    if (currentParentId === 'x') expect(clipboard?.names).toEqual(['two.txt']);

    await useFileStore.getState().undoLastAction();
    expect(client._nodes().find((n) => n.id === '1')!.parentId).toBeNull();
  });

  it('refuses to move a folder into itself or a folder below it', async () => {
    const client = makeMockClient([
      dir('a', 'A', null),
      dir('b', 'B', 'a'),
    ]);
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(null);

    await useFileStore.getState().moveToFolderId(['A'], 'b');
    await useFileStore.getState().moveToFolderId(['A'], 'a');
    expect(client._nodes().find(n => n.id === 'a')!.parentId).toBeNull();
  });

  it('reveals a file deep in the tree: opens its folder with the full path and selects it', async () => {
    const client = makeMockClient([
      dir('a', 'A', null),
      dir('b', 'B', 'a'),
      file('f', 'f.txt', 'b'),
    ]);
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(null);

    expect(await useFileStore.getState().revealNode('f', String)).toBe('f.txt');
    const state = useFileStore.getState();
    expect(state.currentPath).toBe('/A/B');
    expect(state.currentParentId).toBe('b');
    expect(state.resources.map(r => r.name)).toEqual(['f.txt']);
    expect([...state.selectedResources]).toEqual(['f.txt']);
  });

  it('returns null when the revealed node no longer exists', async () => {
    const client = makeMockClient([dir('a', 'A', null)]);
    useFileStore.getState().initClient(client);
    expect(await useFileStore.getState().revealNode('gone', String)).toBeNull();
  });
});

describe('file-store upload result', () => {
  beforeEach(() => {
    useFileStore.setState({
      client: null,
      currentParentId: null,
      currentPath: '/',
      pathStack: [{ id: null, name: '' }],
      resources: [],
      uploadProgress: null,
      uploadAbortController: null,
    });
  });

  it('reports every file when the upload runs to the end', async () => {
    const client = makeMockClient();
    useFileStore.getState().initClient(client);
    const result = await useFileStore.getState().uploadFiles([
      new File(['a'], 'a.txt'), new File(['b'], 'b.txt'),
    ]);
    expect(result).toEqual({ uploaded: 2, failed: [], canceled: false });
  });

  it('reports a cancel and only the files that made it before it', async () => {
    const client = makeMockClient();
    const upload = client.uploadBlob.bind(client);
    let calls = 0;
    client.uploadBlob = (async (file: File) => {
      calls++;
      // Cancel while the second file is on its way up.
      if (calls === 2) useFileStore.getState().cancelUpload();
      return upload(file);
    }) as typeof client.uploadBlob;
    useFileStore.getState().initClient(client);

    const result = await useFileStore.getState().uploadFiles([
      new File(['a'], 'a.txt'), new File(['b'], 'b.txt'), new File(['c'], 'c.txt'),
    ]);
    expect(result).toEqual({ uploaded: 1, failed: [], canceled: true });
    expect(client._nodes().map(n => n.name)).toEqual(['a.txt']);
  });
});

describe('file-store actions by id', () => {
  beforeEach(() => {
    localStorage.clear();
    useFileStore.setState({
      client: null,
      currentParentId: null,
      currentPath: '/',
      pathStack: [{ id: null, name: '' }],
      resources: [],
      allFolders: [],
      favorites: [],
      recentFiles: [],
      selectedResources: new Set(),
      lastAction: null,
    });
  });

  it('renames a folder that is not listed and moves its stars along', async () => {
    const client = makeMockClient([dir('a', 'A', null), dir('b', 'B', 'a')]);
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(null);
    useFileStore.setState({ favorites: ['/A/B', '/Other'] });

    await useFileStore.getState().renameNode('a', 'Alpha');
    expect(client._nodes().find(n => n.id === 'a')!.name).toBe('Alpha');
    expect(useFileStore.getState().favorites).toEqual(['/Alpha/B', '/Other']);
  });

  it.each([
    ['renamed in the list', () => useFileStore.getState().renameResource('B', 'Beta'), '/A/Beta'],
    ['moved by drop', () => useFileStore.getState().moveToFolderId(['B'], 'x'), '/X/B'],
    ['moved in the tree', () => useFileStore.getState().moveNode('b', null), '/B'],
    ['cut and pasted', async () => {
      useFileStore.getState().cutResources(['B']);
      await useFileStore.getState().navigate('x', 'X');
      await useFileStore.getState().pasteResources();
    }, '/X/B'],
  ])('keeps the stars on a folder %s and below it, and on Undo', async (_how, act, path) => {
    const client = makeMockClient([dir('a', 'A', null), dir('b', 'B', 'a'), dir('c', 'C', 'b'), dir('x', 'X', null)]);
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(null);
    await useFileStore.getState().navigate('a', 'A');
    useFileStore.setState({ favorites: ['/A/B', '/A/B/C', '/A'] });

    await act();
    expect(useFileStore.getState().favorites).toEqual([path, `${path}/C`, '/A']);
    await useFileStore.getState().undoLastAction();
    expect(useFileStore.getState().favorites).toEqual(['/A/B', '/A/B/C', '/A']);
  });

  it('updates the path on screen when an open folder is renamed', async () => {
    const client = makeMockClient([dir('a', 'A', null), dir('b', 'B', 'a')]);
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate('a', 'A');
    await useFileStore.getState().navigate('b', 'B');

    await useFileStore.getState().renameNode('a', 'Alpha');
    expect(useFileStore.getState().currentPath).toBe('/Alpha/B');
  });

  it('deletes the open folder and steps out to its parent, dropping its stars', async () => {
    const client = makeMockClient([dir('a', 'A', null), dir('b', 'B', 'a')]);
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate('a', 'A');
    await useFileStore.getState().navigate('b', 'B');
    useFileStore.setState({ favorites: ['/A/B', '/A'] });

    await useFileStore.getState().deleteNode('b');
    const state = useFileStore.getState();
    expect(state.currentPath).toBe('/A');
    expect(state.currentParentId).toBe('a');
    expect(state.favorites).toEqual(['/A']);
  });

  it('shows a recent file under its new name after a rename, and drops it once deleted', async () => {
    const client = makeMockClient([file('r', 'report.txt', null), file('o', 'other.txt', null)]);
    useFileStore.getState().initClient(client, 'acc');
    await useFileStore.getState().navigate(null);
    useFileStore.getState().addRecentFile('report.txt', 'r');
    useFileStore.getState().addRecentFile('other.txt', 'o');
    await useFileStore.getState().renameResource('report.txt', 'final report.txt');
    expect(useFileStore.getState().recentFiles.map(r => [r.id, r.name])).toEqual([['o', 'other.txt'], ['r', 'final report.txt']]);
    const kept = JSON.parse(localStorage.getItem('files-recent-files-by-login') ?? '{}') as Record<string, { name: string }[]>;
    expect(kept.acc.map((r) => r.name)).toContain('final report.txt');
    await useFileStore.getState().deleteResource('other.txt');
    expect(useFileStore.getState().recentFiles.map(r => r.id)).toEqual(['r']);
  });

  it("keeps a shared account's recent files when a listing doesn't cover that account", async () => {
    const client = makeMockClient([file('r', 'report.txt', null)]);
    Object.assign(client, {
      // The other account answers, the owner's listing fails: it adds nothing.
      listAllFileNodesAcrossAccounts: async () => [
        { ...file('r', 'report.txt', null) },
        { ...file('x', 'x.txt', null), id: 'other:x' },
      ],
    });
    useFileStore.getState().initClient(client);
    useFileStore.setState({ recentFiles: [
      { name: 'plan.txt', id: 'owner:p', timestamp: 3 },
      { name: 'gone.txt', id: 'other:gone', timestamp: 2 },
      { name: 'report.txt', id: 'r', timestamp: 1 },
    ] });
    // The own account's listing says nothing about shared files.
    await useFileStore.getState().navigate(null);
    expect(useFileStore.getState().recentFiles.map(r => r.id)).toEqual(['owner:p', 'other:gone', 'r']);
    // Across accounts: the other account answered and has no "gone" any more.
    await useFileStore.getState().navigate('other:x', 'x');
    expect(useFileStore.getState().recentFiles.map(r => r.id)).toEqual(['owner:p', 'r']);
  });

  it("drops a shared account's recent files when it answered without them, or left the session", async () => {
    const client = makeMockClient([file('r', 'report.txt', null)]);
    const share = (id: string) => ({ id, name: id, isPrimary: false, capabilities: { mail: false, sieve: false, calendars: false, contacts: false, filenode: true } });
    Object.assign(client, {
      getSharedAccounts: () => [{ ...share('acct'), isPrimary: true }, share('owner'), share('other')],
      // "other" answers with no files at all; "owner" fails.
      listAllFileNodesWithCoverage: async () => ({ nodes: [{ ...file('r', 'report.txt', null) }], answeredAccountIds: ['acct', 'other'] }),
    });
    useFileStore.getState().initClient(client);
    useFileStore.setState({ recentFiles: [
      { name: 'plan.txt', id: 'owner:p', timestamp: 4 },
      { name: 'gone.txt', id: 'other:gone', timestamp: 3 },
      { name: 'old.txt', id: 'revoked:o', timestamp: 2 },
      { name: 'report.txt', id: 'r', timestamp: 1 },
    ] });
    // The own account's listing already drops the account that left the session.
    await useFileStore.getState().navigate(null);
    expect(useFileStore.getState().recentFiles.map(r => r.id)).toEqual(['owner:p', 'other:gone', 'r']);
    await useFileStore.getState().navigate('other:x', 'x');
    expect(useFileStore.getState().recentFiles.map(r => r.id)).toEqual(['owner:p', 'r']);
  });
});

describe('file-store preview content', () => {
  it('reads a file through the client, so the demo, which has no download URL, can preview it', async () => {
    const client = makeMockClient([file('a', 'notes.txt', null)]);
    Object.assign(client, {
      getBlobDownloadUrl: () => 'data:application/octet-stream;demo-blob=b-a',
      getAuthHeader: () => '',
      fetchBlob: async (blobId: string) => new Blob([`content of ${blobId}`], { type: 'text/plain' }),
    });
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(null);

    const { blob, contentType } = await useFileStore.getState().getFileContent('notes.txt');
    expect(await blob.text()).toBe('content of b-a');
    expect(contentType).toBe('text/plain');
  });
});

describe('file-store new file (#1393)', () => {
  const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

  it('creates a document from its blank template and returns the name the server gave it', async () => {
    const client = makeMockClient([file('a', 'Report.docx', null)]);
    const uploads: File[] = [];
    const upload = client.uploadBlob.bind(client);
    const create = client.createFileNode.bind(client);
    Object.assign(client, {
      uploadBlob: async (f: File) => { uploads.push(f); return upload(f); },
      // Stalwart's onExists: "rename".
      createFileNode: (name: string, ...rest: [string, string, number, string | null]) =>
        create(name === 'Report.docx' ? 'Report (2).docx' : name, ...rest),
    });
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(null);

    const blank = new Blob(['PK blank docx'], { type: DOCX });
    expect(await useFileStore.getState().createFile('Report.docx', blank)).toBe('Report (2).docx');
    expect(await uploads[0].text()).toBe('PK blank docx');
    expect(client._nodes().find(n => n.name === 'Report (2).docx')).toMatchObject({ type: DOCX, size: 13 });
    expect(useFileStore.getState().resources.map(r => r.name)).toContain('Report (2).docx');
  });

  it('creates an empty text file without a template', async () => {
    const client = makeMockClient();
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(null);

    expect(await useFileStore.getState().createFile('notes.txt')).toBe('notes.txt');
    expect(client._nodes()[0]).toMatchObject({ name: 'notes.txt', type: 'text/plain', size: 0 });
  });
});

describe('the trash', () => {
  // An in-memory FileNode server: a folder is a node without a blob, and
  // destroying a node destroys what is below it, as on Stalwart.
  function makeServer(initial: FileNode[]) {
    let nodes = initial.map(n => ({ ...n }));
    let seq = 0;
    const now = () => new Date().toISOString();
    const client = {
      getCapabilities: () => ({}),
      async listAllFileNodes() { return nodes.map(n => ({ ...n })); },
      async listAllFileNodesAcrossAccounts() { return nodes.map(n => ({ ...n })); },
      async createFileDirectory(name: string, parentId: string | null) {
        const node: FileNode = { id: `n${++seq}`, parentId, name, type: '', blobId: null, size: 0, created: now(), modified: now() };
        nodes.push(node);
        return { ...node };
      },
      async updateFileNode(id: string, patch: Partial<FileNode>) {
        Object.assign(nodes.find(n => n.id === id)!, patch);
      },
      async updateFileNodes(updates: Record<string, Partial<FileNode>>) {
        const updated: string[] = [];
        for (const [id, patch] of Object.entries(updates)) {
          const node = nodes.find(n => n.id === id);
          if (!node) continue;
          const clash = nodes.some(n => n.id !== id && (n.parentId ?? null) === (patch.parentId !== undefined ? patch.parentId : node.parentId) && n.name === (patch.name ?? node.name));
          if (clash) continue;
          Object.assign(node, patch);
          updated.push(id);
        }
        return { updated, notUpdated: {} };
      },
      async destroyFileNodes(ids: string[]) {
        const gone = new Set(ids);
        let grew = true;
        while (grew) {
          grew = false;
          for (const n of nodes) {
            if (n.parentId && gone.has(n.parentId) && !gone.has(n.id)) { gone.add(n.id); grew = true; }
          }
        }
        nodes = nodes.filter(n => !gone.has(n.id));
        return { destroyed: [...gone], notDestroyed: [] };
      },
      nodes: () => nodes,
    };
    return client as unknown as IJMAPClient & { nodes: () => FileNode[] };
  }

  const dir = (id: string, name: string, parentId: string | null): FileNode => ({
    id, parentId, name, type: '', blobId: null, size: 0, created: '', modified: '',
  });
  const file = (id: string, name: string, parentId: string | null): FileNode => ({
    id, parentId, name, type: 'text/plain', blobId: `b-${id}`, size: 3, created: '', modified: '',
  });

  const names = () => useFileStore.getState().resources.map(r => r.name);

  describe('file-store trash', () => {
    beforeEach(() => {
      localStorage.clear();
      useFileStore.setState({
        client: null, currentParentId: null, currentPath: '/', pathStack: [{ id: null, name: '' }],
        resources: [], selectedResources: new Set(), clipboard: null, lastAction: null,
        favorites: [], recentFiles: [], trashCount: 0,
      });
    });

    async function open(nodes: FileNode[], folder: string | null = null) {
      const server = makeServer(nodes);
      useFileStore.getState().initClient(server);
      await useFileStore.getState().navigate(folder, folder ?? undefined);
      return server;
    }

    it('moves deleted items into the trash instead of destroying them, and hides the trash', async () => {
      const server = await open([dir('docs', 'Documents', null), file('a', 'a.txt', 'docs'), file('b', 'b.txt', 'docs')], 'docs');
      expect(await useFileStore.getState().trashResources(['a.txt'])).toBe(1);

      expect(server.nodes().find(n => n.id === 'a')).toBeDefined();
      expect(names()).toEqual(['b.txt']);
      expect(useFileStore.getState().trashCount).toBe(1);

      await useFileStore.getState().navigate(null);
      expect(names()).toEqual(['Documents']);
      expect(useFileStore.getState().allFolders.map(f => f.name)).toEqual(['Documents']);
    });

    it('records where an item came from in the name of its delete', () => {
      expect(parseTrashBatchName(trashBatchName('docs', 1730112000000))).toEqual({ deletedAt: 1730112000000, parentId: 'docs' });
      expect(parseTrashBatchName(trashBatchName(null, 1730112000000))).toEqual({ deletedAt: 1730112000000, parentId: null });
      expect(parseTrashBatchName('Holiday photos')).toBeNull();
    });

    it('puts the items back on undo and leaves no empty folder in the trash', async () => {
      const server = await open([dir('docs', 'Documents', null), file('a', 'a.txt', 'docs')], 'docs');
      await useFileStore.getState().trashResources(['a.txt']);
      await useFileStore.getState().undoLastAction();

      expect(names()).toEqual(['a.txt']);
      expect(useFileStore.getState().trashCount).toBe(0);
      const trash = server.nodes().find(n => n.name === '.Trash')!;
      expect(server.nodes().filter(n => n.parentId === trash.id)).toEqual([]);
    });

    it('lists the trash with where each item came from, and restores it there', async () => {
      const server = await open([dir('docs', 'Documents', null), file('a', 'a.txt', 'docs')], 'docs');
      await useFileStore.getState().trashResources(['a.txt']);

      await useFileStore.getState().navigate(TRASH_LOCATION);
      const [item] = useFileStore.getState().resources;
      expect(item.name).toBe('a.txt');
      expect(item.trash?.fromParentId).toBe('docs');
      expect(useFileStore.getState().currentPath).toBe('/.Trash');

      expect(await useFileStore.getState().restoreResources(['a.txt'])).toBe(1);
      expect(server.nodes().find(n => n.id === 'a')?.parentId).toBe('docs');
      expect(names()).toEqual([]);
    });

    it('restores to the root when the folder is gone, under a new name when the old one is taken', async () => {
      const server = await open([dir('docs', 'Documents', null), file('a', 'a.txt', 'docs'), file('top', 'a.txt', null)], 'docs');
      await useFileStore.getState().trashResources(['a.txt']);
      await server.destroyFileNodes(['docs']);

      await useFileStore.getState().navigate(TRASH_LOCATION);
      await useFileStore.getState().restoreResources(['a.txt']);
      const restored = server.nodes().find(n => n.id === 'a')!;
      expect(restored.parentId).toBeNull();
      expect(restored.name).toBe('a (1).txt');
    });

    it('deletes items for good from the trash, and empties it', async () => {
      const server = await open([file('a', 'a.txt', null), file('b', 'b.txt', null)]);
      await useFileStore.getState().trashResources(['a.txt']);
      await useFileStore.getState().trashResources(['b.txt']);
      await useFileStore.getState().navigate(TRASH_LOCATION);

      expect(await useFileStore.getState().purgeResources(['a.txt'])).toBe(1);
      expect(server.nodes().find(n => n.id === 'a')).toBeUndefined();
      expect(names()).toEqual(['b.txt']);

      await useFileStore.getState().emptyTrash();
      expect(server.nodes()).toEqual([]);
      expect(useFileStore.getState().trashCount).toBe(0);
    });

    it('trashes a folder from the tree and steps out of it', async () => {
      const server = await open([dir('docs', 'Documents', null), dir('sub', 'Sub', 'docs')], 'docs');
      await useFileStore.getState().navigate('sub', 'Sub');
      expect(await useFileStore.getState().trashNode('docs')).toBe(true);
      expect(useFileStore.getState().currentParentId).toBeNull();
      expect(server.nodes().find(n => n.id === 'docs')).toBeDefined();
      expect(names()).toEqual([]);
    });

    it('has no trash in a drive someone shared', () => {
      expect(deletesToTrash(null)).toBe(true);
      expect(deletesToTrash('docs')).toBe(true);
      expect(deletesToTrash('e:team')).toBe(false);
      expect(deletesToTrash(TRASH_LOCATION)).toBe(false);
    });

    it('moves a folder of the tree by id, and not into itself', async () => {
      const server = await open([dir('docs', 'Documents', null), dir('sub', 'Sub', 'docs'), dir('arch', 'Archive', null)]);
      expect(await useFileStore.getState().moveNode('docs', 'sub')).toBe(false);
      expect(await useFileStore.getState().moveNode('docs', 'arch')).toBe(true);
      expect(server.nodes().find(n => n.id === 'docs')?.parentId).toBe('arch');
      await useFileStore.getState().undoLastAction();
      expect(server.nodes().find(n => n.id === 'docs')?.parentId).toBeNull();
    });
  });
});

describe('downloading to a folder', () => {
  // #1810: Download to a folder writes a Files folder as folders and files,
  // fetched one at a time, instead of building a zip in memory.

  const node = (id: string, name: string, parentId: string | null, blobId: string | null = null, size = 0): FileNode => ({
    id, name, parentId, type: blobId ? 'image/jpeg' : '', blobId, size,
    created: '2026-10-01T00:00:00Z', modified: '2026-10-01T00:00:00Z',
  });

  const NODES = [
    node('photos', 'Photos', null),
    node('trip', 'Trip', 'photos'),
    node('empty', 'Empty', 'photos'),
    node('a', 'a.jpg', 'photos', 'blob-a', 3),
    node('b', 'b.jpg', 'trip', 'blob-b', 5),
    node('c', 'c.jpg', null, 'blob-c', 1),
  ];

  class Folder implements FolderHandle {
    files = new Map<string, unknown>();
    dirs = new Map<string, Folder>();
    constructor(public name: string) {}
    async getFileHandle(name: string, options?: { create?: boolean }) {
      if (!this.files.has(name)) {
        if (!options?.create) throw Object.assign(new Error('missing'), { name: 'NotFoundError' });
        this.files.set(name, null);
      }
      return {
        createWritable: async () => ({
          write: async (data: unknown) => { this.files.set(name, data); },
          close: async () => {},
        }),
      };
    }
    async getDirectoryHandle(name: string, options?: { create?: boolean }) {
      let dir = this.dirs.get(name);
      if (!dir) {
        if (!options?.create) throw Object.assign(new Error('missing'), { name: 'NotFoundError' });
        dir = new Folder(name);
        this.dirs.set(name, dir);
      }
      return dir;
    }
  }

  function useClient() {
    const fetchBlob = vi.fn(async (blobId: string) => new Blob([blobId]));
    const client = {
      listAllFileNodes: async () => NODES.map((n) => ({ ...n })),
      fetchBlob,
    } as unknown as IJMAPClient;
    useFileStore.setState({ client });
    return { fetchBlob };
  }

  afterEach(() => {
    setDownloadGuard(null);
    useFileStore.setState({ client: null });
  });

  describe('downloadToFolder', () => {
    it('writes a folder with its sub-folders and files', async () => {
      const { fetchBlob } = useClient();
      const root = new Folder('Downloads');
      const result = await useFileStore.getState().downloadToFolder(['photos'], root);
      expect(result).toMatchObject({ folder: 'Downloads', saved: 2, total: 2, stopped: null });
      const photos = root.dirs.get('Photos')!;
      expect([...photos.files.keys()]).toEqual(['a.jpg']);
      expect([...photos.dirs.get('Trip')!.files.keys()]).toEqual(['b.jpg']);
      expect(photos.dirs.get('Empty')).toBeDefined();
      // One at a time, only what was asked for.
      expect(fetchBlob.mock.calls.map((call) => call[0]).sort()).toEqual(['blob-a', 'blob-b']);
    });

    it('stops the request of the file it is at when canceled', async () => {
      const { fetchBlob } = useClient();
      const { signal } = new AbortController();
      await useFileStore.getState().downloadToFolder(['photos'], new Folder('Downloads'), { signal });
      expect((fetchBlob.mock.calls as unknown[][])[0][4]).toEqual({ signal });
    });

    it('puts a file picked next to a folder at the top', async () => {
      useClient();
      const root = new Folder('Downloads');
      await useFileStore.getState().downloadToFolder(['photos', 'c'], root);
      expect([...root.files.keys()]).toEqual(['c.jpg']);
      expect(root.dirs.has('Photos')).toBe(true);
    });

    it('saves nothing when the device policy turned downloads off', async () => {
      const { fetchBlob } = useClient();
      setDownloadGuard(() => false);
      const root = new Folder('Downloads');
      expect(await useFileStore.getState().downloadToFolder(['photos'], root)).toBeNull();
      expect(fetchBlob).not.toHaveBeenCalled();
      expect(root.dirs.size).toBe(0);
    });
  });
});

describe('upload name conflicts', () => {
  // pim-10: an upload whose name is taken asks Replace / Keep both / Skip.
  // Replace gives the existing node new content (same id), Keep both adds
  // "name (1)", Skip leaves it alone.

  function makeClient(initial: FileNode[]) {
    let nodes: FileNode[] = initial.map(n => ({ ...n }));
    let seq = 0;
    const client = {
      getCapabilities: () => ({}),
      getFilesAccountId: () => 'acct',
      async listAllFileNodes() { return nodes.map(n => ({ ...n })); },
      async createFileDirectory(name: string, parentId: string | null) {
        const node: FileNode = { id: `n${++seq}`, parentId, name, type: '', blobId: null, size: 0, created: '', modified: '' };
        nodes.push(node);
        return { ...node };
      },
      async createFileNode(name: string, blobId: string, type: string, size: number, parentId: string | null) {
        const node: FileNode = { id: `n${++seq}`, parentId, name, type, blobId, size, created: '', modified: '' };
        nodes.push(node);
        return { ...node };
      },
      replaceFileNodeBlob: vi.fn(async (id: string, blobId: string) => {
        const node = nodes.find(n => n.id === id);
        if (!node) throw new Error('not found');
        node.blobId = blobId;
      }),
      async uploadBlob() { return { blobId: `blob${++seq}`, type: 'text/plain' }; },
      _nodes: () => nodes,
      _reset: (next: FileNode[]) => { nodes = next; },
    };
    return client as unknown as IJMAPClient & { _nodes: () => FileNode[]; replaceFileNodeBlob: ReturnType<typeof vi.fn> };
  }

  const folder = (id: string, name: string, parentId: string | null): FileNode => ({
    id, parentId, name, type: '', blobId: null, size: 0, created: '', modified: '',
  });
  const file = (id: string, name: string, parentId: string | null): FileNode => ({
    id, parentId, name, type: 'text/plain', blobId: `old-${id}`, size: 3, created: '', modified: '',
  });
  const upload = (name: string, path?: string) => {
    const f = new File(['new'], name, { type: 'text/plain' });
    if (path) Object.defineProperty(f, 'webkitRelativePath', { value: path });
    return f;
  };

  /** Answers every conflict with `choice`, and records what was asked. */
  function answering(choice: UploadConflictChoice | null) {
    const asked: UploadConflict[][] = [];
    const resolveConflicts = vi.fn(async (conflicts: UploadConflict[]) => {
      asked.push(conflicts);
      return choice ? new Map(conflicts.map(c => [c.name, choice])) : null;
    });
    return { asked, resolveConflicts };
  }

  async function start(nodes: FileNode[]) {
    const client = makeClient(nodes);
    useFileStore.getState().initClient(client);
    await useFileStore.getState().navigate(null);
    return client;
  }

  beforeEach(() => {
    useFileStore.setState({
      client: null, currentParentId: null, currentPath: '/', pathStack: [{ id: null, name: '' }],
      resources: [], selectedResources: new Set(), clipboard: null, lastAction: null,
    });
  });

  describe('uploading files whose name is taken (pim-10)', () => {
    it('asks only about the taken names', async () => {
      await start([file('r', 'report.txt', null), folder('d', 'new.txt', null)]);
      const { asked, resolveConflicts } = answering('keep');
      await useFileStore.getState().uploadFiles([upload('report.txt'), upload('other.txt'), upload('new.txt')], { resolveConflicts });
      // A folder named like the file is no conflict: the file is numbered beside it.
      expect(asked).toEqual([[{ name: 'report.txt', kind: 'file' }]]);
    });

    it('Replace gives the existing node the new content and keeps its id', async () => {
      const client = await start([file('r', 'report.txt', null)]);
      const { resolveConflicts } = answering('replace');
      const report = await useFileStore.getState().uploadFiles([upload('report.txt')], { resolveConflicts });
      expect(report.uploaded).toBe(1);
      expect(client.replaceFileNodeBlob).toHaveBeenCalledWith('r', expect.stringMatching(/^blob/));
      const named = client._nodes().filter(n => n.name.startsWith('report'));
      expect(named.map(n => [n.id, n.name])).toEqual([['r', 'report.txt']]);
      expect(named[0].blobId).not.toBe('old-r');
    });

    it('Keep both adds a numbered copy', async () => {
      const client = await start([file('r', 'report.txt', null)]);
      const { resolveConflicts } = answering('keep');
      await useFileStore.getState().uploadFiles([upload('report.txt')], { resolveConflicts });
      expect(client._nodes().map(n => n.name).sort()).toEqual(['report (1).txt', 'report.txt']);
      expect(client.replaceFileNodeBlob).not.toHaveBeenCalled();
    });

    it('Skip leaves the file alone and uploads the rest', async () => {
      const client = await start([file('r', 'report.txt', null)]);
      const { resolveConflicts } = answering('skip');
      const report = await useFileStore.getState().uploadFiles([upload('report.txt'), upload('other.txt')], { resolveConflicts });
      expect(report).toMatchObject({ uploaded: 1, skipped: 1 });
      expect(client._nodes().map(n => [n.name, n.blobId]).sort()).toEqual([['other.txt', expect.stringMatching(/^blob/)], ['report.txt', 'old-r']]);
    });

    it('calling it off uploads nothing', async () => {
      const client = await start([file('r', 'report.txt', null)]);
      const { resolveConflicts } = answering(null);
      const report = await useFileStore.getState().uploadFiles([upload('report.txt'), upload('other.txt')], { resolveConflicts });
      expect(report).toMatchObject({ uploaded: 0, canceled: true });
      expect(client._nodes().map(n => n.name)).toEqual(['report.txt']);
    });
  });

  describe('uploading a folder whose name is taken (pim-10)', () => {
    const tree = () => [
      folder('docs', 'Docs', null),
      file('a', 'a.txt', 'docs'),
      folder('sub', 'Sub', 'docs'),
      file('b', 'b.txt', 'sub'),
    ];
    const files = () => [upload('a.txt', 'Docs/a.txt'), upload('b.txt', 'Docs/Sub/b.txt'), upload('c.txt', 'Docs/Sub/c.txt')];

    it('asks about the folder, and Replace merges into it', async () => {
      const client = await start(tree());
      const { asked, resolveConflicts } = answering('replace');
      const report = await useFileStore.getState().uploadFolder(files(), { resolveConflicts });
      expect(asked).toEqual([[{ name: 'Docs', kind: 'folder' }]]);
      expect(report.uploaded).toBe(3);
      const nodes = client._nodes();
      // No second Docs or Sub; a.txt and b.txt keep their ids with new content; c.txt is new in Sub.
      expect(nodes.filter(n => n.blobId === null).map(n => n.id)).toEqual(['docs', 'sub']);
      expect(nodes.find(n => n.id === 'a')!.blobId).toMatch(/^blob/);
      expect(nodes.find(n => n.id === 'b')!.blobId).toMatch(/^blob/);
      expect(nodes.filter(n => n.parentId === 'sub').map(n => n.name).sort()).toEqual(['b.txt', 'c.txt']);
    });

    it('Keep both makes a second folder', async () => {
      const client = await start(tree());
      const { resolveConflicts } = answering('keep');
      await useFileStore.getState().uploadFolder(files(), { resolveConflicts });
      expect(client._nodes().filter(n => n.parentId === null).length).toBe(2);
      expect(client.replaceFileNodeBlob).not.toHaveBeenCalled();
    });

    it('Skip leaves the folder out', async () => {
      const client = await start(tree());
      const { resolveConflicts } = answering('skip');
      const report = await useFileStore.getState().uploadFolder(files(), { resolveConflicts });
      expect(report).toMatchObject({ uploaded: 0, skipped: 3 });
      expect(client._nodes()).toHaveLength(4);
    });
  });
});

describe('uploading into a folder', () => {
  // pim-p2-6: files dropped on a folder's row go into that folder, and a name
  // taken there (not in the folder in view) asks.

  function makeClient(initial: FileNode[]) {
    const nodes: FileNode[] = initial.map(n => ({ ...n }));
    let seq = 0;
    const client = {
      getCapabilities: () => ({}),
      getFilesAccountId: () => 'acct',
      async listAllFileNodes() { return nodes.map(n => ({ ...n })); },
      async listFileNodes(parentId: string | null) { return nodes.filter(n => (n.parentId ?? null) === parentId).map(n => ({ ...n })); },
      async createFileNode(name: string, blobId: string, type: string, size: number, parentId: string | null) {
        const node: FileNode = { id: `n${++seq}`, parentId, name, type, blobId, size, created: '', modified: '' };
        nodes.push(node);
        return { ...node };
      },
      replaceFileNodeBlob: vi.fn(async () => {}),
      async uploadBlob() { return { blobId: `blob${++seq}`, type: 'text/plain' }; },
      _nodes: () => nodes,
    };
    return client as unknown as IJMAPClient & { _nodes: () => FileNode[] };
  }

  const folder = (id: string, name: string, parentId: string | null): FileNode => ({
    id, parentId, name, type: '', blobId: null, size: 0, created: '', modified: '',
  });
  const file = (id: string, name: string, parentId: string | null): FileNode => ({
    id, parentId, name, type: 'text/plain', blobId: `old-${id}`, size: 3, created: '', modified: '',
  });

  beforeEach(() => {
    useFileStore.setState({
      client: null, currentParentId: null, currentPath: '/', pathStack: [{ id: null, name: '' }],
      resources: [], selectedResources: new Set(), clipboard: null, lastAction: null,
    });
  });

  describe('uploading into a folder of the one in view (pim-p2-6)', () => {
    it('creates the files in that folder and asks about names taken there', async () => {
      const client = makeClient([folder('d', 'Documents', null), file('r', 'report.txt', 'd'), file('t', 'top.txt', null)]);
      useFileStore.getState().initClient(client);
      await useFileStore.getState().navigate(null);
      const asked: UploadConflict[][] = [];
      const resolveConflicts = vi.fn(async (conflicts: UploadConflict[]) => {
        asked.push(conflicts);
        return new Map(conflicts.map(c => [c.name, 'keep' as const]));
      });
      await useFileStore.getState().uploadFiles(
        [new File(['x'], 'report.txt'), new File(['y'], 'top.txt')],
        { resolveConflicts, into: { id: 'd', name: 'Documents' } },
      );
      // report.txt is taken in Documents, top.txt only in the folder in view.
      expect(asked).toEqual([[{ name: 'report.txt', kind: 'file' }]]);
      const added = client._nodes().filter(n => n.id.startsWith('n'));
      expect(added.map(n => [n.name, n.parentId]).sort()).toEqual([['report (1).txt', 'd'], ['top.txt', 'd']]);
    });
  });
});

describe('plugin hooks', () => {
  const dir = (id: string, name: string, parentId: string | null): FileNode => ({
    id, parentId, name, type: 'd', blobId: null, size: 0, created: '', modified: '2026-01-01T00:00:00Z',
  });
  const file = (id: string, name: string, parentId: string | null): FileNode => ({
    id, parentId, name, type: 'text/plain', blobId: `b-${id}`, size: 10, created: '', modified: '2026-01-01T00:00:00Z',
  });

  /** In-memory FileNode backend with spies on every server call. */
  function makeClient(initial: FileNode[]) {
    let nodes = initial.map(n => ({ ...n }));
    let seq = 0;
    const create = (name: string, blobId: string | null, type: string, size: number, parentId: string | null) => {
      const node: FileNode = { id: `new${++seq}`, parentId, name, type, blobId, size, created: '', modified: '' };
      nodes.push(node);
      return { ...node };
    };
    const client = {
      listAllFileNodes: vi.fn(async () => nodes.map(n => ({ ...n }))),
      createFileDirectory: vi.fn(async (name: string, parentId: string | null) => create(name, null, 'd', 0, parentId)),
      createFileNode: vi.fn(async (name: string, blobId: string, type: string, size: number, parentId: string | null) =>
        create(name, blobId, type, size, parentId)),
      updateFileNode: vi.fn(async (id: string, patch: Partial<FileNode>) => {
        const node = nodes.find(n => n.id === id);
        if (node) Object.assign(node, patch);
      }),
      destroyFileNodes: vi.fn(async (ids: string[]) => {
        nodes = nodes.filter(n => !ids.includes(n.id));
        return { destroyed: ids, notDestroyed: [] };
      }),
      copyFileNode: vi.fn(async (id: string, newName: string, parentId: string | null) => {
        const original = nodes.find(n => n.id === id)!;
        return create(newName, original.blobId, original.type, original.size, parentId);
      }),
      uploadBlob: vi.fn(async (f: File) => ({ blobId: `blob-${f.name}`, type: f.type })),
      downloadBlob: vi.fn(async () => undefined),
    };
    return client as unknown as IJMAPClient & typeof client;
  }

  const flush = () => new Promise((r) => setTimeout(r, 0));

  /** A drive with /Docs (a.txt, b.txt) and /Docs/Target, opened at /Docs. */
  async function openDocs() {
    const client = makeClient([
      dir('docs', 'Docs', null),
      file('a', 'a.txt', 'docs'),
      file('b', 'b.txt', 'docs'),
      dir('target', 'Target', 'docs'),
    ]);
    useFileStore.setState({
      client, currentParentId: null, currentPath: '/', pathStack: [{ id: null, name: '' }],
      resources: [], allFolders: [], selectedResources: new Set(), clipboard: null, lastAction: null,
      uploadAbortController: null, uploadProgress: null, hasListed: false,
    });
    await useFileStore.getState().navigate('docs', 'Docs');
    return client;
  }

  const names = () => useFileStore.getState().resources.map(r => r.name).sort();

  describe('file-store plugin hooks: changing files', () => {
    beforeEach(() => clearAllHooks());

    describe('uploads', () => {
      it('asks about each file before it goes up and skips the refused ones', async () => {
        const client = await openDocs();
        const before = vi.fn(({ name }: { name: string }) => {
          expect(client.uploadBlob).not.toHaveBeenCalled();
          return name !== 'no.txt';
        });
        const after = vi.fn();
        fileHooks.onBeforeFileUpload.register('test', before);
        fileHooks.onAfterFileUpload.register('test', after);

        const yes = new File(['hello'], 'yes.txt', { type: 'text/plain' });
        const no = new File(['nope'], 'no.txt', { type: 'text/plain' });
        const result = await useFileStore.getState().uploadFiles([yes, no]);
        await flush();

        expect(before).toHaveBeenCalledTimes(2);
        expect(before).toHaveBeenCalledWith({ name: 'yes.txt', size: 5, type: 'text/plain', path: '/Docs' });
        expect(result.uploaded).toBe(1);
        expect(client.uploadBlob).toHaveBeenCalledTimes(1);
        expect(names()).not.toContain('no.txt');
        expect(after).toHaveBeenCalledOnce();
        expect(after.mock.calls[0][0]).toMatchObject({ name: 'yes.txt', type: 'file', mimeType: 'text/plain', path: '/Docs' });
      });

      it('uploads nothing when every file is refused', async () => {
        const client = await openDocs();
        fileHooks.onBeforeFileUpload.register('test', () => false);

        await useFileStore.getState().uploadFile(new File(['x'], 'x.txt'));
        const result = await useFileStore.getState().uploadFiles([new File(['y'], 'y.txt')]);

        expect(result).toEqual({ uploaded: 0, failed: [], canceled: false });
        expect(client.uploadBlob).not.toHaveBeenCalled();
        expect(client.createFileNode).not.toHaveBeenCalled();
      });

      it('does not create the folder of a refused file in a folder upload', async () => {
        const client = await openDocs();
        const after = vi.fn();
        fileHooks.onBeforeFileUpload.register('test', ({ path }: { path: string }) => path !== '/Docs/secret');
        fileHooks.onAfterFileUpload.register('test', after);

        const inSub = new File(['s'], 'key.pem');
        Object.defineProperty(inSub, 'webkitRelativePath', { value: 'secret/key.pem' });
        const top = new File(['t'], 'readme.md');
        await useFileStore.getState().uploadFolder([inSub, top]);
        await flush();

        expect(client.createFileDirectory).not.toHaveBeenCalled();
        expect(after).toHaveBeenCalledOnce();
        expect(after.mock.calls[0][0]).toMatchObject({ name: 'readme.md', path: '/Docs' });
      });

      it('does not report an upload the server refused', async () => {
        const client = await openDocs();
        client.createFileNode.mockRejectedValueOnce(new Error('quota'));
        const after = vi.fn();
        fileHooks.onAfterFileUpload.register('test', after);

        const report = await useFileStore.getState().uploadFiles([new File(['x'], 'x.txt')]);
        await flush();
        expect(report.uploaded).toBe(0);
        expect(report.failed.map((f) => f.name)).toEqual(['x.txt']);
        expect(after).not.toHaveBeenCalled();
      });

      it('reports a cancelled upload, but only while one runs', async () => {
        await openDocs();
        const cancelled = vi.fn();
        fileHooks.onFileUploadCancel.register('test', cancelled);

        useFileStore.getState().cancelUpload();
        useFileStore.setState({
          uploadAbortController: new AbortController(),
          uploadProgress: { name: 'big.iso', loaded: 1, total: 9, current: 1, totalFiles: 1 },
        });
        useFileStore.getState().cancelUpload();
        await flush();

        expect(cancelled).toHaveBeenCalledOnce();
        expect(cancelled).toHaveBeenCalledWith({ name: 'big.iso', path: '/Docs' });
      });
    });

    it('reports a created folder', async () => {
      await openDocs();
      const created = vi.fn();
      fileHooks.onDirectoryCreate.register('test', created);

      await useFileStore.getState().createDirectory('New');
      await flush();

      expect(created).toHaveBeenCalledOnce();
      expect(created.mock.calls[0][0]).toMatchObject({ name: 'New', type: 'directory', path: '/Docs' });
    });

    describe('delete', () => {
      it('asks once for all files and reports them', async () => {
        const client = await openDocs();
        const before = vi.fn(() => {
          expect(client.destroyFileNodes).not.toHaveBeenCalled();
          return true;
        });
        const after = vi.fn();
        fileHooks.onBeforeFileDelete.register('test', before);
        fileHooks.onAfterFileDelete.register('test', after);

        expect(await useFileStore.getState().deleteResources(['a.txt', 'b.txt'])).toBe(true);
        await flush();

        expect(before).toHaveBeenCalledOnce();
        const asked = (before.mock.calls[0] as unknown as [{ files: { id: string; path: string }[] }])[0];
        expect(asked.files.map(f => f.id)).toEqual(['a', 'b']);
        expect(asked.files[0].path).toBe('/Docs');
        expect(after).toHaveBeenCalledOnce();
        expect(after.mock.calls[0][0].files.map((f: { id: string }) => f.id)).toEqual(['a', 'b']);
      });

      it('keeps everything when a plugin says no', async () => {
        const client = await openDocs();
        const after = vi.fn();
        fileHooks.onBeforeFileDelete.register('test', () => false);
        fileHooks.onAfterFileDelete.register('test', after);

        expect(await useFileStore.getState().deleteResource('a.txt')).toBe(false);
        expect(await useFileStore.getState().deleteResources(['a.txt', 'b.txt'])).toBe(false);
        expect(await useFileStore.getState().deleteNode('target')).toBe(false);
        await flush();

        expect(client.destroyFileNodes).not.toHaveBeenCalled();
        expect(names()).toEqual(['Target', 'a.txt', 'b.txt']);
        expect(after).not.toHaveBeenCalled();
      });

      it('does not report a delete the server refused', async () => {
        const client = await openDocs();
        client.destroyFileNodes.mockRejectedValueOnce(new Error('locked'));
        const after = vi.fn();
        fileHooks.onAfterFileDelete.register('test', after);

        await expect(useFileStore.getState().deleteResource('a.txt')).rejects.toThrow();
        await flush();
        expect(after).not.toHaveBeenCalled();
      });

      it('reports a folder deleted from the tree with its path', async () => {
        await openDocs();
        const after = vi.fn();
        fileHooks.onAfterFileDelete.register('test', after);

        await useFileStore.getState().deleteNode('target');
        await flush();
        expect(after.mock.calls[0][0].files[0]).toMatchObject({ id: 'target', name: 'Target', type: 'directory', path: '/Docs' });
      });
    });

    describe('rename', () => {
      it('passes the file and new name first, then the previous name', async () => {
        const client = await openDocs();
        const before = vi.fn(() => {
          expect(client.updateFileNode).not.toHaveBeenCalled();
          return true;
        });
        const after = vi.fn();
        fileHooks.onBeforeFileRename.register('test', before);
        fileHooks.onFileRename.register('test', after);

        expect(await useFileStore.getState().renameResource('a.txt', 'c.txt')).toBe(true);
        await flush();

        expect(before).toHaveBeenCalledWith({ file: expect.objectContaining({ id: 'a', name: 'a.txt', path: '/Docs' }), newName: 'c.txt' });
        expect(after).toHaveBeenCalledWith({ file: expect.objectContaining({ id: 'a', name: 'c.txt' }), previousName: 'a.txt' });
      });

      it('keeps the name when a plugin says no', async () => {
        const client = await openDocs();
        const after = vi.fn();
        fileHooks.onBeforeFileRename.register('test', () => false);
        fileHooks.onFileRename.register('test', after);

        expect(await useFileStore.getState().renameResource('a.txt', 'c.txt')).toBe(false);
        expect(await useFileStore.getState().renameNode('target', 'Moved')).toBe(false);
        await flush();

        expect(client.updateFileNode).not.toHaveBeenCalled();
        expect(useFileStore.getState().lastAction).toBeNull();
        expect(after).not.toHaveBeenCalled();
      });

      it('does not report a rename the server refused', async () => {
        const client = await openDocs();
        client.updateFileNode.mockRejectedValueOnce(new Error('taken'));
        const after = vi.fn();
        fileHooks.onFileRename.register('test', after);

        await expect(useFileStore.getState().renameNode('target', 'X')).rejects.toThrow();
        await flush();
        expect(after).not.toHaveBeenCalled();
      });
    });

    describe('move and copy', () => {
      it('asks once for all moved files with the target path', async () => {
        const client = await openDocs();
        const before = vi.fn(() => {
          expect(client.updateFileNode).not.toHaveBeenCalled();
          return true;
        });
        const after = vi.fn();
        fileHooks.onBeforeFileMove.register('test', before);
        fileHooks.onFileMove.register('test', after);

        expect(await useFileStore.getState().moveToFolderId(['a.txt', 'b.txt'], 'target')).toBe(true);
        await flush();

        expect(before).toHaveBeenCalledOnce();
        const asked = (before.mock.calls[0] as unknown as [{ files: { id: string }[]; toPath: string }])[0];
        expect(asked.files.map(f => f.id)).toEqual(['a', 'b']);
        expect(asked.toPath).toBe('/Docs/Target');
        expect(after).toHaveBeenCalledOnce();
        expect(after.mock.calls[0][0].toPath).toBe('/Docs/Target');
        expect(after.mock.calls[0][0].files.map((f: { id: string }) => f.id)).toEqual(['a', 'b']);
      });

      it('moves nothing when a plugin says no', async () => {
        const client = await openDocs();
        const after = vi.fn();
        fileHooks.onBeforeFileMove.register('test', () => false);
        fileHooks.onFileMove.register('test', after);

        expect(await useFileStore.getState().moveToFolderId(['a.txt'], 'target')).toBe(false);
        expect(await useFileStore.getState().moveToFolder(['a.txt'], 'Target')).toBe(false);
        expect(await useFileStore.getState().moveToParent(['a.txt'])).toBe(false);
        useFileStore.getState().cutResources(['b.txt']);
        await useFileStore.getState().navigate('target', 'Target');
        expect(await useFileStore.getState().pasteResources()).toBe(false);
        await flush();

        expect(client.updateFileNode).not.toHaveBeenCalled();
        expect(useFileStore.getState().clipboard).not.toBeNull();
        expect(after).not.toHaveBeenCalled();
      });

      it('reports only the files that moved before a failure', async () => {
        const client = await openDocs();
        client.updateFileNode.mockImplementationOnce(async () => undefined).mockRejectedValueOnce(new Error('denied'));
        const after = vi.fn();
        fileHooks.onFileMove.register('test', after);

        await expect(useFileStore.getState().moveToParent(['a.txt', 'b.txt'])).rejects.toThrow('denied');
        await flush();

        expect(after).toHaveBeenCalledOnce();
        expect(after.mock.calls[0][0]).toMatchObject({ toPath: '/', files: [expect.objectContaining({ id: 'a', path: '/' })] });
      });

      it('reports cut and paste as a move and copy and paste as a copy', async () => {
        await openDocs();
        const moved = vi.fn();
        const copied = vi.fn();
        fileHooks.onFileMove.register('test', moved);
        fileHooks.onFileCopy.register('test', copied);

        useFileStore.getState().copyResources(['a.txt']);
        await useFileStore.getState().navigate('target', 'Target');
        await useFileStore.getState().pasteResources();
        await useFileStore.getState().navigate('docs', 'Docs');
        useFileStore.getState().cutResources(['b.txt']);
        await useFileStore.getState().navigate('target', 'Target');
        await useFileStore.getState().pasteResources();
        await flush();

        expect(copied).toHaveBeenCalledOnce();
        const copy = copied.mock.calls[0][0];
        expect(copy.toPath).toBe('/Docs/Target');
        expect(copy.files[0]).toMatchObject({ name: 'a.txt', path: '/Docs/Target' });
        expect(copy.files[0].id).not.toBe('a');
        expect(moved).toHaveBeenCalledOnce();
        expect(moved.mock.calls[0][0]).toMatchObject({ toPath: '/Docs/Target', files: [expect.objectContaining({ id: 'b', path: '/Docs/Target' })] });
      });

      it('reports a duplicate with the new copy', async () => {
        await openDocs();
        const duplicated = vi.fn();
        fileHooks.onFileDuplicate.register('test', duplicated);

        await useFileStore.getState().duplicateResource('a.txt');
        await flush();

        expect(duplicated).toHaveBeenCalledOnce();
        expect(duplicated.mock.calls[0][0]).toMatchObject({ name: 'a (copy).txt', path: '/Docs', type: 'file' });
      });
    });

    describe('download', () => {
      it('reports each downloaded file', async () => {
        await openDocs();
        const downloaded = vi.fn();
        fileHooks.onFileDownload.register('test', downloaded);

        await useFileStore.getState().downloadResources(['a.txt', 'b.txt']);
        await useFileStore.getState().downloadNode('a');
        await flush();

        expect(downloaded.mock.calls.map(c => [c[0].id, c[0].path])).toEqual([['a', '/Docs'], ['b', '/Docs'], ['a', '/Docs']]);
      });

      it('does not report a failed download', async () => {
        const client = await openDocs();
        client.downloadBlob.mockRejectedValueOnce(new Error('gone'));
        const downloaded = vi.fn();
        fileHooks.onFileDownload.register('test', downloaded);

        await expect(useFileStore.getState().downloadResource('a.txt')).rejects.toThrow();
        await flush();
        expect(downloaded).not.toHaveBeenCalled();
      });
    });
  });

  describe('file-store plugin hooks: navigation, selection, favourites, undo', () => {
    beforeEach(() => clearAllHooks());

    it('reports each newly opened folder, but not a refresh', async () => {
      const navigated = vi.fn();
      fileHooks.onFileNavigate.register('test', navigated);

      await openDocs();
      await useFileStore.getState().refresh();
      await useFileStore.getState().navigate('target', 'Target');
      await useFileStore.getState().navigateUp();
      await useFileStore.getState().navigateByPath('/');
      await flush();

      expect(navigated.mock.calls.map(c => c[0])).toEqual([
        { path: '/Docs' },
        { path: '/Docs/Target' },
        { path: '/Docs' },
        { path: '/' },
      ]);
    });

    it('does not report a folder that failed to load', async () => {
      const client = await openDocs();
      client.listAllFileNodes.mockRejectedValueOnce(new Error('offline'));
      const navigated = vi.fn();
      fileHooks.onFileNavigate.register('test', navigated);

      await useFileStore.getState().navigate('target', 'Target');
      await flush();
      expect(navigated).not.toHaveBeenCalled();
    });

    it('reports selection changes with the selected files, and only real ones', async () => {
      await openDocs();
      const selection = vi.fn();
      fileHooks.onFileSelectionChange.register('test', selection);
      const store = useFileStore.getState();

      store.selectResource('a.txt');
      store.selectResource('a.txt'); // same: no change
      store.toggleSelect('b.txt');
      store.setSelection(new Set(['a.txt', 'b.txt'])); // same: no change
      store.clearSelection();
      store.selectAll();
      await flush();

      const calls = selection.mock.calls.map(c => c[0].files.map((f: { id: string }) => f.id).sort());
      expect(calls).toEqual([['a'], ['a', 'b'], [], ['a', 'b', 'target']]);
      expect(selection.mock.calls[0][0].files[0]).toMatchObject({ name: 'a.txt', path: '/Docs' });
    });

    it('reports starring and unstarring a folder', async () => {
      await openDocs();
      const toggled = vi.fn();
      fileHooks.onFileFavoriteToggle.register('test', toggled);
      useFileStore.setState({ favorites: [] });

      useFileStore.getState().toggleFavorite('/Docs/Target');
      useFileStore.getState().toggleFavorite('/Docs/Target');
      await flush();

      expect(toggled.mock.calls.map(c => c[0])).toEqual([
        { file: expect.objectContaining({ id: 'target', name: 'Target', type: 'directory', path: '/Docs' }), favorite: true },
        { file: expect.objectContaining({ id: 'target' }), favorite: false },
      ]);
    });

    it('reports an undone rename', async () => {
      await openDocs();
      const undone = vi.fn();
      fileHooks.onFileUndo.register('test', undone);

      await useFileStore.getState().renameResource('a.txt', 'c.txt');
      await useFileStore.getState().undoLastAction();
      await flush();

      expect(undone).toHaveBeenCalledOnce();
      expect(undone).toHaveBeenCalledWith({
        action: { type: 'rename', entries: [{ id: 'a', from: { name: 'a.txt' }, to: { name: 'c.txt' } }] },
      });
    });

    it('does not report an undo the server refused', async () => {
      const client = await openDocs();
      await useFileStore.getState().renameResource('a.txt', 'c.txt');
      client.updateFileNode.mockRejectedValueOnce(new Error('nope'));
      const undone = vi.fn();
      fileHooks.onFileUndo.register('test', undone);

      await expect(useFileStore.getState().undoLastAction()).rejects.toThrow();
      await flush();
      expect(undone).not.toHaveBeenCalled();
    });
  });
});
