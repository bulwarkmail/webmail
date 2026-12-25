// @vitest-environment node
/**
 * The sync engine against an in-memory disk (main's answers) and a fake FileNode server
 * (Stalwart's). Each test changes one side or both and checks both sides afterwards.
 */
import { describe, expect, it } from 'vitest';
import type { FilesRoot } from '@/lib/desktop/types';
import { FilesSyncEngine, type EngineTiming } from '../engine';
import { namingFor } from '../names';
import { parseRecord } from '../state';
import { FakeDisk } from './helpers/fake-disk';
import { FakeServer, type FakeServerOptions } from './helpers/fake-server';

const FAST: Partial<EngineTiming> = { localDelayMs: 0, remoteDelayMs: 0, pollMs: 1e9, rescanMs: 1e9, retryMs: [1e9], soonMs: 5, fetchWaitMs: 2000 };

interface Setup {
  server: FakeServer;
  disk: FakeDisk;
  engine: FilesSyncEngine;
  root: FilesRoot;
  sync: () => Promise<void>;
  kinds: () => string[];
}

async function setup(options: { server?: FakeServerOptions; drive?: boolean; remoteFolder?: string | null; platform?: string; seed?: (server: FakeServer, disk: FakeDisk, rootId: string) => void } = {}): Promise<Setup> {
  const server = new FakeServer(options.server);
  const platform = options.platform ?? 'win32';
  const disk = new FakeDisk({ caseInsensitive: platform !== 'linux', drive: options.drive });
  let remoteId: string | null = null;
  if (options.remoteFolder !== null && !options.drive) remoteId = server.folder(options.remoteFolder ?? 'Sync').id;
  const root = disk.addRoot({ id: 'r1', account: 'a1', kind: options.drive ? 'drive' : 'folder', remoteId });
  options.seed?.(server, disk, root.id);
  const engine = new FilesSyncEngine({ controls: disk, naming: namingFor(platform), device: 'Laptop', readUrl: disk.readUrl, timing: FAST, now: () => disk.clock });
  engine.start();
  engine.setAccount('a1', server.remote());
  const sync = async () => {
    await engine.refreshRoots();
    engine.syncNow();
    await engine.settled();
  };
  await sync();
  return { server, disk, engine, root, sync, kinds: () => engine.activity.map((entry) => `${entry.kind} ${entry.path}${entry.detail ? ` (${entry.detail})` : ''}`).reverse() };
}

/** What's under the root's Files folder, as paths relative to it. */
function remoteUnder(server: FakeServer, folder = 'Sync'): string[] {
  return server.listing().filter((path) => path.startsWith(`${folder}/`)).map((path) => path.slice(folder.length + 1)).filter(Boolean);
}

describe('first sync', () => {
  it('puts both sides together without deleting anything', async () => {
    const { server, disk } = await setup({
      seed: (s, d, rootId) => {
        const sync = s.find('Sync')!;
        const docs = s.folder('Docs', sync.id);
        s.file('a.txt', docs.id, 'remote a');
        s.file('top.txt', sync.id, 'top');
        d.write(rootId, 'notes.txt', 'local notes');
        d.write(rootId, 'Pics/p.png', 'png');
      },
    });
    expect(disk.listing('r1')).toEqual(['Docs/', 'Docs/a.txt', 'Pics/', 'Pics/p.png', 'notes.txt', 'top.txt']);
    expect(remoteUnder(server)).toEqual(['Docs/', 'Docs/a.txt', 'Pics/', 'Pics/p.png', 'notes.txt', 'top.txt']);
    expect(disk.read('r1', 'Docs/a.txt')).toBe('remote a');
    expect(server.content(server.find('Sync/notes.txt')!.id)).toBe('local notes');
    expect(disk.trashed).toEqual([]);
    const record = parseRecord(disk.states.get('r1') ?? null, server.find('Sync')!.id);
    expect(record.items.map((item) => item.path).sort()).toEqual(['Docs', 'Docs/a.txt', 'Pics', 'Pics/p.png', 'notes.txt', 'top.txt']);
  });

  it('takes the same file on both sides as one, and keeps both when they differ', async () => {
    const { server, disk, kinds } = await setup({
      seed: (s, d, rootId) => {
        const sync = s.find('Sync')!;
        s.file('same.txt', sync.id, 'identical');
        s.file('differ.txt', sync.id, 'from files');
        d.write(rootId, 'same.txt', 'identical');
        d.write(rootId, 'differ.txt', 'from here');
      },
    });
    expect(server.uploads).toEqual([9]);
    expect(disk.read('r1', 'differ.txt')).toBe('from files');
    const copy = disk.listing('r1').find((path) => path.startsWith('differ (conflict, Laptop, '));
    expect(copy).toBeDefined();
    expect(disk.read('r1', copy!)).toBe('from here');
    expect(server.content(server.find(`Sync/${copy}`)!.id)).toBe('from here');
    expect(kinds()).toContain(`conflict differ.txt (${copy})`);
  });

  it('syncs the top of Files, without the trash, when the pair names no folder', async () => {
    const s = await setup({
      remoteFolder: null,
      seed: (server) => {
        server.file('root.txt', null, 'at the top');
        server.file('old.txt', server.folder('.Trash').id, 'deleted');
      },
    });
    expect(s.disk.listing('r1')).toEqual(['root.txt']);
    s.disk.write('r1', 'up.txt', 'new');
    await s.sync();
    expect(s.server.listing()).toEqual(['root.txt', 'up.txt']);
  });
});

describe('files the computer makes for itself', () => {
  it('never uploads them', async () => {
    const s = await setup({ seed: (server, disk, rootId) => { disk.write(rootId, 'desktop.ini', 'x'); disk.write(rootId, 'Docs/~$report.docx', 'lock'); disk.write(rootId, 'Docs/report.docx', 'r'); } });
    expect(remoteUnder(s.server)).toEqual(['Docs/', 'Docs/report.docx']);
  });
});

describe('renames and moves', () => {
  it('sends a rename and a move made here, without uploading again', async () => {
    const s = await setup({ seed: (server, disk, rootId) => { disk.write(rootId, 'a.txt', 'aaa'); disk.mkdirUser(rootId, 'Folder'); } });
    const id = s.server.find('Sync/a.txt')!.id;
    const uploads = s.server.uploads.length;
    s.disk.moveUser('r1', 'a.txt', 'Folder/b.txt');
    await s.sync();
    expect(remoteUnder(s.server)).toEqual(['Folder/', 'Folder/b.txt']);
    expect(s.server.find('Sync/Folder/b.txt')!.id).toBe(id);
    expect(s.server.uploads.length).toBe(uploads);
    expect(s.kinds()).toContain('moved Folder/b.txt (a.txt)');
  });

  it('moves a file here when it moved in Files, keeping the same file', async () => {
    const s = await setup({ seed: (server) => { const sync = server.find('Sync')!; server.folder('Other', sync.id); server.file('x.txt', sync.id, 'xx'); } });
    const fileId = s.disk.node('r1', 'x.txt').fileId;
    const downloads = s.server.downloads.length;
    s.server.rename(s.server.find('Sync/x.txt')!.id, 'y.txt', s.server.find('Sync/Other')!.id);
    await s.sync();
    expect(s.disk.listing('r1')).toEqual(['Other/', 'Other/y.txt']);
    expect(s.disk.node('r1', 'Other/y.txt').fileId).toBe(fileId);
    expect(s.server.downloads.length).toBe(downloads);
  });

  it('brings a rename and an edit made in Files at once, also into a new folder, with one download', async () => {
    const s = await setup({ seed: (server) => { const sync = server.find('Sync')!; server.file('a.txt', sync.id, 'a'); server.file('b.txt', sync.id, 'b'); } });
    const [a, b] = [s.server.find('Sync/a.txt')!.id, s.server.find('Sync/b.txt')!.id];
    const downloads = s.server.downloads.length;
    s.server.rename(a, 'a2.txt');
    s.server.edit(a, 'a edited');
    s.server.rename(b, 'b2.txt', s.server.folder('New', s.server.find('Sync')!.id).id);
    s.server.edit(b, 'b edited');
    await s.sync();
    await s.sync();
    expect(s.disk.listing('r1')).toEqual(['New/', 'New/b2.txt', 'a2.txt']);
    expect([s.disk.read('r1', 'a2.txt'), s.disk.read('r1', 'New/b2.txt')]).toEqual(['a edited', 'b edited']);
    expect(remoteUnder(s.server)).toEqual(['New/', 'New/b2.txt', 'a2.txt']);
    expect([s.server.find('Sync/a2.txt')!.id, s.server.find('Sync/New/b2.txt')!.id]).toEqual([a, b]);
    expect(s.server.downloads.length).toBe(downloads + 2);
    expect(s.server.uploads).toEqual([]);
  });

  it('sends an edit made here to a file that was renamed in Files meanwhile, and brings one the other way', async () => {
    const s = await setup({ seed: (server) => { const sync = server.find('Sync')!; server.file('a.txt', sync.id, 'a'); server.file('b.txt', sync.id, 'b'); } });
    const [a, b] = [s.server.find('Sync/a.txt')!.id, s.server.find('Sync/b.txt')!.id];
    s.server.rename(a, 'a2.txt');
    s.disk.write('r1', 'a.txt', 'a edited here');
    s.disk.moveUser('r1', 'b.txt', 'b2.txt');
    s.server.edit(b, 'b edited there');
    await s.sync();
    await s.sync();
    expect(s.disk.listing('r1')).toEqual(['a2.txt', 'b2.txt']);
    expect(remoteUnder(s.server)).toEqual(['a2.txt', 'b2.txt']);
    expect([s.server.content(a), s.disk.read('r1', 'a2.txt')]).toEqual(['a edited here', 'a edited here']);
    expect([s.server.content(b), s.disk.read('r1', 'b2.txt')]).toEqual(['b edited there', 'b edited there']);
    expect(s.server.uploads).toHaveLength(1);
    expect(s.server.downloads).toHaveLength(3);
  });

  it('gives the placeholder on the drive the new name and the new size of a file renamed and edited in Files', async () => {
    const s = await setup({ drive: true, seed: (server) => server.file('a.txt', null, 'a') });
    const id = s.server.find('a.txt')!.id;
    s.server.rename(id, 'a2.txt', s.server.folder('New').id);
    s.server.edit(id, 'a edited');
    await s.sync();
    await s.sync();
    expect(s.disk.listing('r1')).toEqual(['New/', 'New/a2.txt']);
    expect(s.disk.node('r1', 'New/a2.txt').size).toBe('a edited'.length);
    expect(s.server.listing()).toEqual(['New/', 'New/a2.txt']);
    expect(s.server.uploads).toEqual([]);
  });

  it('sends a rename and an edit made here at once into a new folder, with one upload', async () => {
    const s = await setup({ seed: (server) => server.file('a.txt', server.find('Sync')!.id, 'a') });
    const id = s.server.find('Sync/a.txt')!.id;
    s.disk.mkdirUser('r1', 'New');
    s.disk.moveUser('r1', 'a.txt', 'New/a2.txt');
    s.disk.write('r1', 'New/a2.txt', 'edited here');
    await s.sync();
    await s.sync();
    expect(remoteUnder(s.server)).toEqual(['New/', 'New/a2.txt']);
    expect(s.server.find('Sync/New/a2.txt')!.id).toBe(id);
    expect(s.disk.listing('r1')).toEqual(['New/', 'New/a2.txt']);
    expect(s.server.uploads).toHaveLength(1);
    expect(s.server.downloads).toHaveLength(1);
  });

  it("takes Files' name when both sides renamed a file, without a copy or a transfer", async () => {
    const s = await setup({ seed: (server) => server.file('a.txt', server.find('Sync')!.id, 'a') });
    s.disk.moveUser('r1', 'a.txt', 'here.txt');
    s.server.rename(s.server.find('Sync/a.txt')!.id, 'files.txt');
    await s.sync();
    await s.sync();
    expect(s.disk.listing('r1')).toEqual(['files.txt']);
    expect(remoteUnder(s.server)).toEqual(['files.txt']);
    expect(s.server.uploads).toEqual([]);
    expect(s.server.downloads).toHaveLength(1);
    expect(s.kinds().some((line) => line.startsWith('conflict'))).toBe(false);
  });

  it('keeps a move in Files into a new folder when the file changed on both sides', async () => {
    const s = await setup({ seed: (server) => server.file('a.txt', server.find('Sync')!.id, 'a') });
    const id = s.server.find('Sync/a.txt')!.id;
    s.server.rename(id, 'a2.txt', s.server.folder('New', s.server.find('Sync')!.id).id);
    s.server.edit(id, 'from files');
    s.disk.write('r1', 'a.txt', 'from here');
    await s.sync();
    await s.sync();
    expect(s.server.find('Sync/New/a2.txt')!.id).toBe(id);
    expect(s.disk.read('r1', 'New/a2.txt')).toBe('from files');
    const copies = s.disk.listing('r1').filter((path) => path.includes('(conflict'));
    expect(copies).toHaveLength(1);
    expect(s.disk.read('r1', copies[0])).toBe('from here');
    expect(remoteUnder(s.server)).toEqual(s.disk.listing('r1'));
    expect(s.server.downloads).toHaveLength(2);
  });

  it('takes a file moved out of the synced folder away on the other side, edited or not, and nothing comes back', async () => {
    const s = await setup({ seed: (server) => { const sync = server.find('Sync')!; for (const name of ['kept.txt', 'plain.txt', 'edited.txt', 'here.txt']) server.file(name, sync.id, name); } });
    const other = s.server.folder('Other').id;
    s.server.rename(s.server.find('Sync/plain.txt')!.id, 'plain.txt', other);
    const edited = s.server.find('Sync/edited.txt')!.id;
    s.server.rename(edited, 'renamed.txt', other);
    s.server.edit(edited, 'new content');
    s.disk.deleteUser('r1', 'here.txt');
    await s.sync();
    await s.sync();
    expect(s.disk.listing('r1')).toEqual(['kept.txt']);
    expect(s.disk.trashed.sort()).toEqual(['edited.txt', 'plain.txt']);
    expect(remoteUnder(s.server)).toEqual(['kept.txt']);
    expect(remoteUnder(s.server, 'Other')).toEqual(['plain.txt', 'renamed.txt']);
    expect(s.server.uploads).toEqual([]);
    expect(s.server.downloads).toHaveLength(4);
  });

  it('moves a whole folder either way with what is in it', async () => {
    const s = await setup({ seed: (server, disk, rootId) => { disk.write(rootId, 'A/one.txt', '1'); disk.write(rootId, 'A/B/two.txt', '2'); } });
    s.disk.moveUser('r1', 'A', 'Renamed');
    await s.sync();
    expect(remoteUnder(s.server)).toEqual(['Renamed/', 'Renamed/B/', 'Renamed/B/two.txt', 'Renamed/one.txt']);
    s.server.rename(s.server.find('Sync/Renamed')!.id, 'Back');
    await s.sync();
    expect(s.disk.listing('r1')).toEqual(['Back/', 'Back/B/', 'Back/B/two.txt', 'Back/one.txt']);
    // What is in it isn't new: nothing goes up again.
    expect(remoteUnder(s.server)).toEqual(s.disk.listing('r1'));
    expect(s.server.uploads).toHaveLength(2);
    expect(s.engine.activity.filter((entry) => entry.kind === 'error')).toEqual([]);
    expect(s.disk.trashed).toEqual([]);
  });

  it('lets the place in Files win when both sides renamed the same file', async () => {
    const s = await setup({ seed: (server, disk, rootId) => disk.write(rootId, 'doc.txt', 'd') });
    s.disk.moveUser('r1', 'doc.txt', 'mine.txt');
    s.server.rename(s.server.find('Sync/doc.txt')!.id, 'theirs.txt');
    await s.sync();
    expect(s.disk.listing('r1')).toEqual(['theirs.txt']);
    expect(remoteUnder(s.server)).toEqual(['theirs.txt']);
  });

  it('does case-only renames both ways', async () => {
    const s = await setup({ seed: (server, disk, rootId) => disk.write(rootId, 'readme.txt', 'r') });
    s.disk.moveUser('r1', 'readme.txt', 'README.txt');
    await s.sync();
    expect(remoteUnder(s.server)).toEqual(['README.txt']);
    s.server.rename(s.server.find('Sync/README.txt')!.id, 'ReadMe.txt');
    await s.sync();
    expect(s.disk.listing('r1')).toEqual(['ReadMe.txt']);
    expect(s.server.uploads.length).toBe(1);
  });
});

describe('conflicts', () => {
  it('keeps both versions when both sides changed a file', async () => {
    const s = await setup({ seed: (server, disk, rootId) => disk.write(rootId, 'report.txt', 'v1') });
    const id = s.server.find('Sync/report.txt')!.id;
    s.disk.write('r1', 'report.txt', 'mine, longer');
    s.server.edit(id, 'theirs');
    await s.sync();
    expect(s.disk.read('r1', 'report.txt')).toBe('theirs');
    expect(s.server.content(id)).toBe('theirs');
    const copy = s.disk.listing('r1').find((path) => path.startsWith('report (conflict, Laptop, '))!;
    expect(copy).toMatch(/^report \(conflict, Laptop, \d{4}-\d\d-\d\d \d\d\.\d\d\)\.txt$/);
    expect(s.disk.read('r1', copy)).toBe('mine, longer');
    expect(s.server.content(s.server.find(`Sync/${copy}`)!.id)).toBe('mine, longer');
    expect(s.engine.activity.some((entry) => entry.kind === 'conflict' && entry.detail === copy)).toBe(true);
  });

  it('brings back a file deleted here that was changed in Files', async () => {
    const s = await setup({ seed: (server, disk, rootId) => disk.write(rootId, 'keep.txt', 'v1') });
    const id = s.server.find('Sync/keep.txt')!.id;
    s.disk.deleteUser('r1', 'keep.txt');
    s.server.edit(id, 'edited elsewhere');
    await s.sync();
    expect(s.disk.read('r1', 'keep.txt')).toBe('edited elsewhere');
    expect(s.server.find('Sync/keep.txt')!.id).toBe(id);
  });

  it('uploads again a file changed here that was deleted in Files', async () => {
    const s = await setup({ seed: (server, disk, rootId) => disk.write(rootId, 'mine.txt', 'v1') });
    s.server.destroyTree(s.server.find('Sync/mine.txt')!.id);
    s.disk.write('r1', 'mine.txt', 'v2 here');
    await s.sync();
    expect(s.server.content(s.server.find('Sync/mine.txt')!.id)).toBe('v2 here');
    expect(s.disk.read('r1', 'mine.txt')).toBe('v2 here');
  });

  it('keeps a folder deleted in Files when something new was put in it here', async () => {
    const s = await setup({ seed: (server, disk, rootId) => disk.write(rootId, 'F/old.txt', 'old') });
    s.server.destroyTree(s.server.find('Sync/F')!.id);
    s.disk.write('r1', 'F/new.txt', 'new');
    await s.sync();
    expect(remoteUnder(s.server)).toEqual(['F/', 'F/new.txt', 'F/old.txt']);
    expect(s.disk.trashed).toEqual([]);
  });
});

describe('deletes', () => {
  it('puts a file deleted here into the Files trash', async () => {
    const s = await setup({ seed: (server, disk, rootId) => { disk.write(rootId, 'gone.txt', 'g'); disk.write(rootId, 'stay.txt', 's'); } });
    const id = s.server.find('Sync/gone.txt')!.id;
    s.disk.deleteUser('r1', 'gone.txt');
    await s.sync();
    expect(remoteUnder(s.server)).toEqual(['stay.txt']);
    const trashed = s.server.listing(true).find((path) => path.endsWith('/gone.txt'))!;
    expect(trashed).toMatch(new RegExp(`^\\.Trash/\\d+~${s.server.find('Sync')!.id}/gone\\.txt$`));
    expect(s.server.nodes.has(id)).toBe(true);
    expect(s.kinds()).toContain('trashed gone.txt');
  });

  it('puts a file deleted in Files into the computer trash', async () => {
    const s = await setup({ seed: (server, disk, rootId) => { disk.write(rootId, 'x.txt', 'x'); disk.write(rootId, 'y.txt', 'y'); } });
    s.server.destroyTree(s.server.find('Sync/x.txt')!.id);
    await s.sync();
    expect(s.disk.listing('r1')).toEqual(['y.txt']);
    expect(s.disk.trashed).toEqual(['x.txt']);
  });

  function many(server: FakeServer, disk: FakeDisk, rootId: string): void {
    void server;
    for (let i = 0; i < 60; i += 1) disk.write(rootId, `bulk/f${i}.txt`, `file ${i}`);
    disk.write(rootId, 'other.txt', 'o');
  }

  it('asks before many deletes made here, and brings them back on no', async () => {
    const s = await setup({ seed: many });
    s.disk.deleteUser('r1', 'bulk');
    await s.sync();
    expect(s.engine.status().r1).toMatchObject({ state: 'confirm-delete', massDelete: { count: 61, deletedOn: 'this-computer' } });
    expect(remoteUnder(s.server)).toContain('bulk/f0.txt');
    expect(s.kinds()).toContain('mass-delete  (61)');
    s.engine.confirmMassDelete('r1', false);
    await s.engine.settled();
    expect(s.disk.listing('r1').filter((path) => path.startsWith('bulk/')).length).toBe(61);
    expect(s.engine.status().r1.state).toBe('idle');
  });

  it('deletes them on yes', async () => {
    const s = await setup({ seed: many });
    s.disk.deleteUser('r1', 'bulk');
    await s.sync();
    s.engine.confirmMassDelete('r1', true);
    await s.engine.settled();
    expect(remoteUnder(s.server)).toEqual(['other.txt']);
    expect(s.server.listing(true).filter((path) => path.startsWith('.Trash/')).length).toBe(63);
  });

  it('asks before many deletes from Files, and uploads them again on no', async () => {
    const s = await setup({ seed: many });
    s.server.destroyTree(s.server.find('Sync/bulk')!.id);
    await s.sync();
    expect(s.engine.status().r1).toMatchObject({ state: 'confirm-delete', massDelete: { count: 61, deletedOn: 'files' } });
    expect(s.disk.trashed).toEqual([]);
    s.engine.confirmMassDelete('r1', false);
    await s.engine.settled();
    expect(remoteUnder(s.server).filter((path) => path.startsWith('bulk/')).length).toBe(61);
  });

  it('removes them here on yes', async () => {
    const s = await setup({ seed: many });
    s.server.destroyTree(s.server.find('Sync/bulk')!.id);
    await s.sync();
    s.engine.confirmMassDelete('r1', true);
    await s.engine.settled();
    expect(s.disk.listing('r1')).toEqual(['other.txt']);
    expect(s.disk.trashed).toEqual(['bulk']);
  });

  it('asks when more than half of a root goes at once', async () => {
    const s = await setup({ seed: (server, disk, rootId) => { for (let i = 0; i < 12; i += 1) disk.write(rootId, `f${i}.txt`, `${i}`); } });
    for (let i = 0; i < 7; i += 1) s.disk.deleteUser('r1', `f${i}.txt`);
    await s.sync();
    expect(s.engine.status().r1.state).toBe('confirm-delete');
  });
});

describe('names the disk cannot hold', () => {
  it('shows them under another name here and never renames them in Files', async () => {
    const s = await setup({
      seed: (server) => {
        const sync = server.find('Sync')!;
        server.file('a:b?.txt', sync.id, 'colon');
        server.file('CON.txt', sync.id, 'device');
        server.file('trail.', sync.id, 'dot');
        server.file('Report.txt', sync.id, 'upper');
        server.file('report.txt', sync.id, 'lower');
      },
    });
    expect(s.disk.listing('r1')).toEqual(['CON_.txt', 'Report.txt', 'a：b？.txt', 'report (2).txt', 'trail._']);
    // The line names the file as Files has it and as it is here, and why (files-p3-12).
    expect(s.kinds()).toEqual(expect.arrayContaining(['renamed-for-disk a:b?.txt (a：b？.txt)', 'renamed-for-disk report.txt (report (2).txt)']));
    const why = Object.fromEntries(s.engine.activity.filter((entry) => entry.kind === 'renamed-for-disk').map((entry) => [entry.path, entry.messageKey]));
    expect(why).toMatchObject({ 'a:b?.txt': 'disk_name', 'report.txt': 'disk_case', 'CON.txt': 'disk_name' });
    const id = s.server.find('Sync/a:b?.txt')!.id;
    // An edit here goes to the same node, under the name it has in Files.
    s.disk.write('r1', 'a：b？.txt', 'edited');
    s.disk.write('r1', 'report (2).txt', 'lower edited');
    await s.sync();
    expect(s.server.content(id)).toBe('edited');
    expect(s.server.content(s.server.find('Sync/report.txt')!.id)).toBe('lower edited');
    expect(remoteUnder(s.server)).toEqual(['CON.txt', 'Report.txt', 'a:b?.txt', 'report.txt', 'trail.']);
    // Another pass changes nothing on either side.
    const sets = s.server.sets.length;
    await s.sync();
    expect(s.server.sets.length).toBe(sets);
  });

  it('keeps the name in Files when the disk name is renamed back and forth', async () => {
    const s = await setup({ seed: (server) => server.file('q?.txt', server.find('Sync')!.id, 'q') });
    s.server.rename(s.server.find('Sync/q?.txt')!.id, 'r?.txt');
    await s.sync();
    expect(s.disk.listing('r1')).toEqual(['r？.txt']);
    expect(remoteUnder(s.server)).toEqual(['r?.txt']);
  });

  it('leaves names alone on a disk that takes them', async () => {
    const s = await setup({ platform: 'linux', seed: (server) => { server.file('a:b.txt', server.find('Sync')!.id, '1'); server.file('A:b.txt', server.find('Sync')!.id, '2'); } });
    expect(s.disk.listing('r1')).toEqual(['A:b.txt', 'a:b.txt']);
  });
});

describe('reading and uploading', () => {
  it('shows a file as syncing while it is uploaded', async () => {
    const { server, disk, engine, sync } = await setup({ seed: (s) => { s.file('a.txt', s.find('Sync')!.id, 'one'); } });
    const id = server.find('Sync/a.txt')!.id;
    expect(engine.items('a1')[id]).toBe('synced');
    const upload = server.upload.bind(server);
    const during: (string | undefined)[] = [];
    server.upload = async (...args) => {
      during.push(engine.items('a1')[id]);
      return upload(...args);
    };
    disk.write('r1', 'a.txt', 'one, changed');
    await sync();
    expect(during).toEqual(['syncing']);
    expect(engine.items('a1')[id]).toBe('synced');
  });

  it('carries on when a file is renamed while it uploads', async () => {
    const s = await setup();
    s.disk.write('r1', 'big.txt', 'content');
    s.server.beforeRequest = () => {
      if (s.server.uploads.length === 1 && s.disk.has('r1', 'big.txt')) s.disk.moveUser('r1', 'big.txt', 'renamed.txt');
    };
    await s.sync();
    s.server.beforeRequest = null;
    await s.sync();
    expect(remoteUnder(s.server)).toEqual(['renamed.txt']);
    expect(s.server.uploads.length).toBe(1);
    expect(s.disk.listing('r1')).toEqual(['renamed.txt']);
  });

  it('does not upload a file that changed while it was read, and uploads it once it holds still', async () => {
    const s = await setup();
    s.disk.write('r1', 'live.log', 'first');
    let writes = 0;
    s.disk.onRead = (rootId, path) => {
      if (writes < 1) {
        writes += 1;
        s.disk.write(rootId, path, 'first and more');
      }
    };
    await s.sync();
    expect(s.server.uploads).toEqual([14]);
    expect(s.server.content(s.server.find('Sync/live.log')!.id)).toBe('first and more');
  });

  it('keeps a file over the upload limit here, says so once, and uploads it once it fits', async () => {
    const s = await setup({ server: { maxSizeUpload: 10 } });
    s.disk.write('r1', 'huge.bin', 'x'.repeat(20));
    await s.sync();
    await s.sync();
    expect(s.server.uploads).toEqual([]);
    // Listed as can't sync until it fits or goes (files-p3-13).
    expect(s.engine.status().r1.cantSync).toEqual([{ path: 'huge.bin', limit: 10 }]);
    expect(s.engine.activity.filter((entry) => entry.kind === 'too-large')).toEqual([expect.objectContaining({ path: 'huge.bin', detail: '10', messageKey: 'errors.too_large' })]);
    s.disk.write('r1', 'huge.bin', 'small');
    await s.sync();
    expect(s.server.content(s.server.find('Sync/huge.bin')!.id)).toBe('small');
    expect(s.engine.status().r1.cantSync).toEqual([]);
  });

  it('keeps a shortcut to another computer in Files, says so once, and tries a new version', async () => {
    const s = await setup();
    s.disk.isShortcut = (path, content) => path.endsWith('.lnk') && content.startsWith('remote');
    const node = s.server.file('share.lnk', s.server.find('Sync')!.id, 'remote 1');
    const said = () => s.engine.activity.filter((entry) => entry.messageKey === 'errors.shortcut');
    await s.sync();
    await s.sync();
    expect(said()).toEqual([expect.objectContaining({ kind: 'error', direction: 'down', path: 'share.lnk' })]);
    expect(s.server.downloads).toHaveLength(1);
    expect(s.disk.listing('r1')).toEqual([]);
    expect(remoteUnder(s.server)).toEqual(['share.lnk']);
    s.server.edit(node.id, 'local');
    await s.sync();
    expect(s.disk.read('r1', 'share.lnk')).toBe('local');
    // Replaced by one again: what's here stays, and the new content is asked for once.
    s.server.edit(node.id, 'remote 2');
    await s.sync();
    await s.sync();
    expect(s.disk.read('r1', 'share.lnk')).toBe('local');
    expect(s.server.downloads).toHaveLength(3);
    expect(said()).toHaveLength(2);
  });

  it('still syncs what is in a file whose rename to a shortcut was held back', async () => {
    const s = await setup({ seed: (server) => server.file('note.txt', server.find('Sync')!.id, 'remote') });
    s.disk.isShortcut = (path, content) => path.endsWith('.lnk') && content.startsWith('remote');
    const id = s.server.find('Sync/note.txt')!.id;
    s.server.rename(id, 'note.lnk');
    await s.sync();
    await s.sync();
    expect(s.disk.listing('r1')).toEqual(['note.txt']);
    expect(s.engine.activity.filter((entry) => entry.messageKey === 'errors.shortcut')).toHaveLength(1);
    // An edit here goes up, and the name that then fits is taken over.
    s.disk.write('r1', 'note.txt', 'edited here');
    await s.sync();
    expect(s.server.content(id)).toBe('edited here');
    expect(remoteUnder(s.server)).toEqual(['note.lnk']);
    expect(s.disk.listing('r1')).toEqual(['note.lnk']);
  });

  it('leaves a local file alone when the one in Files under its name is held back', async () => {
    const isShortcut = (path: string, content: string) => path.endsWith('.lnk') && content.startsWith('remote');
    const moves: string[] = [];
    const watch = (disk: FakeDisk) => {
      disk.isShortcut = isShortcut;
      const move = disk.move.bind(disk);
      disk.move = (rootId, from, to, expect_) => { moves.push(`${from} > ${to}`); return move(rootId, from, to, expect_); };
    };
    // New on both sides under one name.
    const s = await setup({ seed: (server, disk, rootId) => { watch(disk); server.file('a.lnk', server.find('Sync')!.id, 'remote a'); disk.write(rootId, 'a.lnk', 'mine'); } });
    const fileId = s.disk.node('r1', 'a.lnk').fileId;
    await s.sync();
    // Synced, then changed on both sides.
    s.disk.write('r1', 'b.lnk', 'b');
    await s.sync();
    s.disk.write('r1', 'b.lnk', 'b here');
    s.server.edit(s.server.find('Sync/b.lnk')!.id, 'remote b');
    await s.sync();
    await s.sync();
    expect(s.disk.listing('r1')).toEqual(['a.lnk', 'b.lnk']);
    expect([s.disk.read('r1', 'a.lnk'), s.disk.read('r1', 'b.lnk')]).toEqual(['mine', 'b here']);
    expect(s.disk.node('r1', 'a.lnk').fileId).toBe(fileId);
    // Aside for the moment of the commit, and back.
    expect(moves.map((move) => move.replace(/ \(conflict[^)]*\)/, ' copy'))).toEqual(['a.lnk > a copy.lnk', 'a copy.lnk > a.lnk', 'b.lnk > b copy.lnk', 'b copy.lnk > b.lnk']);
    expect(remoteUnder(s.server)).toEqual(['a.lnk', 'b.lnk']);
    expect(s.engine.activity.filter((entry) => entry.kind === 'error' || entry.kind === 'conflict').map((entry) => `${entry.path} ${entry.messageKey}`)).toEqual(['b.lnk errors.name_held', 'b.lnk errors.shortcut', 'a.lnk errors.name_held', 'a.lnk errors.shortcut']);
    expect(s.server.downloads).toHaveLength(2);
    // Renamed in Files to something that is no shortcut: it comes down.
    s.server.rename(s.server.find('Sync/a.lnk')!.id, 'a.txt');
    await s.sync();
    expect(s.disk.read('r1', 'a.txt')).toBe('remote a');
    expect(s.disk.read('r1', 'a.lnk')).toBe('mine');
  });

  it("keeps the computer's own desktop.ini when Files has another", async () => {
    const s = await setup({ seed: (server, disk, rootId) => { server.file('desktop.ini', server.find('Sync')!.id, 'from files'); disk.write(rootId, 'desktop.ini', 'own'); } });
    await s.sync();
    expect(s.disk.listing('r1')).toEqual(['desktop.ini']);
    expect(s.disk.read('r1', 'desktop.ini')).toBe('own');
  });

  it('leaves a conflict on a file another program has open for later, and writes nothing meanwhile', async () => {
    const s = await setup({ seed: (server) => server.file('doc.docx', server.find('Sync')!.id, 'v1') });
    const id = s.server.find('Sync/doc.docx')!.id;
    // Main tells of every change on the disk, the engine's own too. Ten are enough to see that it ends.
    let wakes = 10;
    const wake = <T extends { ok: boolean }>(result: T): T => {
      if (result.ok && wakes > 0) {
        wakes -= 1;
        setTimeout(() => s.disk.emit('r1', ['x']), 0);
      }
      return result;
    };
    const { move, remove, commitWrite } = s.disk;
    let open = true;
    s.disk.move = async (rootId, from, to, expect_) => (open && from === 'doc.docx' ? { ok: false, error: 'busy' } : wake(await move.call(s.disk, rootId, from, to, expect_)));
    s.disk.remove = async (rootId, path, expect_) => wake(await remove.call(s.disk, rootId, path, expect_));
    s.disk.commitWrite = async (writeId) => wake(await commitWrite.call(s.disk, writeId));
    s.disk.write('r1', 'doc.docx', 'edited here');
    s.server.edit(id, 'edited there');
    await s.sync();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await s.engine.settled();
    expect(wakes).toBe(10);
    expect(s.disk.listing('r1')).toEqual(['doc.docx']);
    expect(s.disk.read('r1', 'doc.docx')).toBe('edited here');
    expect(s.disk.trashed).toEqual([]);
    expect(s.disk.openWrites).toBe(0);
    expect(s.server.downloads).toHaveLength(2);
    open = false;
    await s.sync();
    expect(s.disk.read('r1', 'doc.docx')).toBe('edited there');
    const copy = s.disk.listing('r1').find((path) => path.includes('(conflict'))!;
    expect(s.disk.read('r1', copy)).toBe('edited here');
    expect(s.disk.listing('r1')).toHaveLength(2);
    expect(remoteUnder(s.server)).toEqual(s.disk.listing('r1'));
  });

  it.each(['the move aside', 'the commit', 'the last move'])('keeps both versions under their names when the app stops at %s of a conflict', async (at) => {
    const s = await setup({ seed: (server) => server.file('doc.docx', server.find('Sync')!.id, 'v1') });
    const id = s.server.find('Sync/doc.docx')!.id;
    const { move, commitWrite } = s.disk;
    s.disk.move = (rootId, from, to, expect_) => {
      if (at === (from === 'doc.docx' ? 'the move aside' : 'the last move')) s.disk.locked = true;
      return move.call(s.disk, rootId, from, to, expect_);
    };
    s.disk.commitWrite = (writeId) => {
      if (at === 'the commit') s.disk.locked = true;
      return commitWrite.call(s.disk, writeId);
    };
    s.disk.write('r1', 'doc.docx', 'edited here');
    s.server.edit(id, 'edited there');
    await s.sync();
    s.engine.stop();
    s.disk.move = move;
    s.disk.commitWrite = commitWrite;
    s.disk.locked = false;
    const again = new FilesSyncEngine({ controls: s.disk, naming: namingFor('win32'), device: 'Laptop', readUrl: s.disk.readUrl, timing: FAST, now: () => s.disk.clock });
    again.start();
    again.setAccount('a1', s.server.remote());
    await again.refreshRoots();
    await again.settled();
    again.syncNow();
    await again.settled();
    again.stop();
    const listing = s.disk.listing('r1');
    expect(listing).toEqual([expect.stringMatching(/^doc \(conflict, Laptop, [^()]*\)\.docx$/), 'doc.docx']);
    expect(listing.map((path) => s.disk.read('r1', path))).toEqual(['edited here', 'edited there']);
    expect(remoteUnder(s.server)).toEqual(listing);
    expect(s.server.content(id)).toBe('edited there');
    expect(s.server.find('Sync/doc.docx')!.id).toBe(id);
  });

  it('never sends the version from Files that a virus scanner held on its way into place', async () => {
    const s = await setup({ seed: (server) => server.file('doc.docx', server.find('Sync')!.id, 'v1') });
    const { move, remove, commitWrite } = s.disk;
    let held: string | null = null;
    s.disk.commitWrite = async (writeId) => {
      const done = await commitWrite.call(s.disk, writeId);
      if (done.ok && held === null) held = done.value.path;
      return done;
    };
    s.disk.move = async (rootId, from, to, expect_) => (from === held ? { ok: false, error: 'busy' } : move.call(s.disk, rootId, from, to, expect_));
    s.disk.remove = async (rootId, path, expect_) => (path === held ? { ok: false, error: 'busy' } : remove.call(s.disk, rootId, path, expect_));
    s.disk.write('r1', 'doc.docx', 'edited here');
    s.server.edit(s.server.find('Sync/doc.docx')!.id, 'edited there');
    await s.sync();
    held = '';
    await s.sync();
    await s.sync();
    expect(s.disk.listing('r1')).toHaveLength(2);
    expect(remoteUnder(s.server)).toEqual(s.disk.listing('r1'));
    expect(s.server.uploads).toHaveLength(1);
    expect(s.disk.read('r1', 'doc.docx')).toBe('edited there');
  });

  it('says that a shortcut is held back, and brings its next version, when the shell knew of it before', async () => {
    const s = await setup({ seed: (server) => server.file('note.txt', server.find('Sync')!.id, 'remote') });
    const id = s.server.find('Sync/note.txt')!.id;
    // An earlier record went: main answers `changed` from the start.
    const { move, commitWrite } = s.disk;
    s.disk.isShortcut = (path, content) => path.endsWith('.lnk') && content.startsWith('remote');
    const told = <T extends { ok: boolean }>(result: T): T => (!result.ok && 'reason' in result ? { ...result, error: 'changed' } : result);
    s.disk.move = async (rootId, from, to, expect_) => told(await move.call(s.disk, rootId, from, to, expect_));
    s.disk.commitWrite = async (writeId) => told(await commitWrite.call(s.disk, writeId));
    s.server.rename(id, 'note.lnk');
    s.server.file('new.lnk', s.server.find('Sync')!.id, 'remote new');
    await s.sync();
    await s.sync();
    expect(s.engine.activity.filter((entry) => entry.messageKey === 'errors.shortcut').map((entry) => entry.path).sort()).toEqual(['new.lnk', 'note.txt']);
    expect(s.engine.items('a1')[id]).toBe('error');
    s.server.edit(id, 'harmless');
    await s.sync();
    expect(s.disk.listing('r1')).toEqual(['note.lnk']);
    expect(s.disk.read('r1', 'note.lnk')).toBe('harmless');
  });

  it('keeps a file moved on the drive and a new one saved under its old name apart, without its content here', async () => {
    const s = await setup({ drive: true, seed: (server) => { server.folder('Old'); server.file('r.txt', null, 'the old report'); server.file('q.txt', null, 'old q'); } });
    const [r, q] = [s.server.find('r.txt')!.id, s.server.find('q.txt')!.id];
    s.disk.moveUser('r1', 'r.txt', 'Old/r.txt');
    s.disk.write('r1', 'r.txt', 'new');
    // Into a folder Files doesn't have yet.
    s.disk.mkdirUser('r1', 'Fresh');
    s.disk.moveUser('r1', 'q.txt', 'Fresh/q.txt');
    s.disk.write('r1', 'q.txt', 'new q');
    await s.sync();
    await s.sync();
    expect(s.server.listing()).toEqual(['Fresh/', 'Fresh/q.txt', 'Old/', 'Old/r.txt', 'q.txt', 'r.txt']);
    expect([s.server.find('Old/r.txt')!.id, s.server.find('Fresh/q.txt')!.id]).toEqual([r, q]);
    expect(['Old/r.txt', 'r.txt', 'Fresh/q.txt', 'q.txt'].map((path) => s.server.content(s.server.find(path)!.id))).toEqual(['the old report', 'new', 'old q', 'new q']);
    expect(s.disk.node('r1', 'Old/r.txt').placeholder).toMatchObject({ identity: r, inSync: true });
  });

  it("says once per version that a file here isn't sent because its name is held back in Files", async () => {
    const s = await setup({ seed: (server) => { const sync = server.find('Sync')!; server.file('a.lnk', sync.id, 'remote'); server.file('b.lnk', sync.id, 'b'); } });
    s.disk.isShortcut = (path, content) => path.endsWith('.lnk') && content.startsWith('remote');
    s.disk.deleteUser('r1', 'a.lnk');
    s.server.edit(s.server.find('Sync/a.lnk')!.id, 'remote a');
    s.server.edit(s.server.find('Sync/b.lnk')!.id, 'remote b');
    await s.sync();
    const said = () => s.engine.activity.filter((entry) => entry.messageKey === 'errors.name_held').map((entry) => `${entry.direction} ${entry.path}`).sort();
    expect(said()).toEqual([]);
    s.disk.write('r1', 'a.lnk', 'mine');
    s.disk.write('r1', 'b.lnk', 'mine too');
    await s.sync();
    await s.sync();
    expect(said()).toEqual(['up a.lnk', 'up b.lnk']);
    s.disk.write('r1', 'a.lnk', 'mine 2');
    await s.sync();
    await s.sync();
    expect(said()).toEqual(['up a.lnk', 'up a.lnk', 'up b.lnk']);
    expect(s.server.uploads).toEqual([]);
  });

  it('deletes a folder in Files that was deleted here, with a shortcut in it that was held back', async () => {
    const isShortcut = (path: string, content: string) => path.endsWith('.lnk') && content.startsWith('remote');
    const seed = (server: FakeServer, disk: FakeDisk) => {
      disk.isShortcut = isShortcut;
      const folder = server.folder('F', server.find('Sync')!.id);
      server.file('x.txt', folder.id, 'x');
      server.file('e.lnk', folder.id, 'remote');
      server.file('note.txt', folder.id, 'remote note');
    };
    const s = await setup({ seed });
    s.server.rename(s.server.find('Sync/F/note.txt')!.id, 'note.lnk');
    await s.sync();
    s.disk.deleteUser('r1', 'F');
    await s.sync();
    await s.sync();
    expect(s.disk.listing('r1')).toEqual([]);
    expect(remoteUnder(s.server)).toEqual([]);
    // Another version nobody here has heard of: the folder comes back, as for any change in Files.
    const other = await setup({ seed });
    other.disk.deleteUser('r1', 'F');
    other.server.edit(other.server.find('Sync/F/e.lnk')!.id, 'remote 2');
    await other.sync();
    expect(remoteUnder(other.server)).toContain('F/e.lnk');
  });

  it('sends a file moved here into a folder that was deleted in Files meanwhile', async () => {
    const s = await setup({ seed: (server) => { const sync = server.find('Sync')!; server.folder('F', sync.id); server.file('a.txt', sync.id, 'a'); } });
    const id = s.server.find('Sync/a.txt')!.id;
    s.server.destroyTree(s.server.find('Sync/F')!.id);
    s.disk.moveUser('r1', 'a.txt', 'F/a.txt');
    await s.sync();
    await s.sync();
    expect(remoteUnder(s.server)).toEqual(['F/', 'F/a.txt']);
    expect(s.server.find('Sync/F/a.txt')!.id).toBe(id);
    expect(s.disk.listing('r1')).toEqual(['F/', 'F/a.txt']);
    expect(s.server.uploads).toEqual([]);
  });

  it('sends a new file under a free name when Files gave its name to another one', async () => {
    const s = await setup({ seed: (server) => { const sync = server.find('Sync')!; server.file('b.txt', sync.id, 'b'); server.folder('G', sync.id); } });
    s.disk.write('r1', 'a.txt', 'mine');
    s.disk.mkdirUser('r1', 'N');
    s.disk.write('r1', 'N/in.txt', 'in');
    s.server.rename(s.server.find('Sync/b.txt')!.id, 'a.txt');
    s.server.rename(s.server.find('Sync/G')!.id, 'N');
    await s.sync();
    await s.sync();
    await s.sync();
    expect(remoteUnder(s.server)).toEqual(['N (2)/', 'N (2)/in.txt', 'N/', 'a (2).txt', 'a.txt']);
    expect(['a.txt', 'a (2).txt'].map((path) => s.server.content(s.server.find(`Sync/${path}`)!.id))).toEqual(['b', 'mine']);
    expect(s.disk.read('r1', 'a.txt')).toBe('mine');
    expect(s.server.uploads).toHaveLength(2);
    expect(s.engine.activity.filter((entry) => entry.kind === 'error')).toEqual([]);
  });

  it('sends a move here under a free name when Files gave the name to another file', async () => {
    const s = await setup({ seed: (server) => { const sync = server.find('Sync')!; server.folder('F', sync.id); server.file('a.txt', sync.id, 'a'); } });
    const id = s.server.find('Sync/a.txt')!.id;
    s.disk.moveUser('r1', 'a.txt', 'F/c.txt');
    s.disk.write('r1', 'F/c.txt', 'a edited');
    s.server.file('c.txt', s.server.find('Sync/F')!.id, 'c');
    await s.sync();
    const sets = s.server.sets.length;
    await s.sync();
    expect(s.server.sets).toHaveLength(sets);
    expect(remoteUnder(s.server)).toEqual(['F/', 'F/c (2).txt', 'F/c.txt']);
    expect(s.server.find('Sync/F/c (2).txt')!.id).toBe(id);
    expect(s.server.content(id)).toBe('a edited');
    expect(s.disk.listing('r1').filter((path) => path.startsWith('F/c')).map((path) => s.disk.read('r1', path)).sort()).toEqual(['a edited', 'c']);
    expect(s.engine.activity.filter((entry) => entry.kind === 'error')).toEqual([]);
  });

  it.each(['the app stops before the move', 'the file is open and the app stops before the next save'])('keeps an edit on the drive when Files changed the file too and %s', async (how) => {
    const s = await setup({ drive: true, seed: (server) => server.file('b.docx', null, 'v1') });
    const id = s.server.find('b.docx')!.id;
    s.disk.editInPlace('r1', 'b.docx', 'my edit');
    s.server.edit(id, 'their edit');
    const { move, saveState } = s.disk;
    s.disk.move = async (rootId, from, to, expect_) => {
      if (how === 'the app stops before the move') s.disk.locked = true;
      else {
        // One more save, then nothing: the next one is the end of the pass.
        let saves = 1;
        s.disk.saveState = async (root, state) => {
          if (saves <= 0) s.disk.locked = true;
          saves -= 1;
          return saveState.call(s.disk, root, state);
        };
        return { ok: false, error: 'busy' };
      }
      return move.call(s.disk, rootId, from, to, expect_);
    };
    await s.sync();
    const kept = parseRecord(s.disk.states.get('r1') ?? null, null).items.some((item) => item.id === id);
    expect(kept).toBe(how !== 'the app stops before the move');
    s.engine.stop();
    s.disk.move = move;
    s.disk.saveState = saveState;
    s.disk.locked = false;
    const again = new FilesSyncEngine({ controls: s.disk, naming: namingFor('win32'), device: 'Laptop', readUrl: s.disk.readUrl, timing: FAST, now: () => s.disk.clock });
    again.start();
    again.setAccount('a1', s.server.remote());
    await again.refreshRoots();
    await again.settled();
    again.syncNow();
    await again.settled();
    again.stop();
    const listing = s.server.listing();
    expect(listing).toEqual([expect.stringMatching(/^b \(conflict, Laptop, [^()]*\)\.docx$/), 'b.docx']);
    expect(listing.map((path) => s.server.content(s.server.find(path)!.id))).toEqual(['my edit', 'their edit']);
    expect(s.server.find('b.docx')!.id).toBe(id);
    expect(s.disk.listing('r1')).toEqual(listing);
    expect(s.disk.read('r1', listing[0])).toBe('my edit');
  });

  it("gives a new item in Files its own name here when the one that had it was deleted there", async () => {
    const s = await setup({ seed: (server) => { const sync = server.find('Sync')!; server.file('a.txt', sync.id, 'old'); server.file('b.txt', server.folder('F', sync.id).id, 'b'); } });
    const sync = s.server.find('Sync')!.id;
    s.server.destroyTree(s.server.find('Sync/a.txt')!.id);
    s.server.file('a.txt', sync, 'new');
    s.server.destroyTree(s.server.find('Sync/F')!.id);
    s.server.file('c.txt', s.server.folder('F', sync).id, 'c');
    await s.sync();
    if (s.engine.status().r1.state === 'confirm-delete') s.engine.confirmMassDelete('r1', true);
    await s.engine.settled();
    expect(s.disk.listing('r1')).toEqual(['F/', 'F/c.txt', 'a.txt']);
    expect(s.disk.read('r1', 'a.txt')).toBe('new');
    expect(remoteUnder(s.server)).toEqual(s.disk.listing('r1'));
  });

  it('takes a save on the drive that keeps the original as a backup as an edit of the file', async () => {
    const s = await setup({ drive: true, seed: (server) => server.file('doc.txt', null, 'v1') });
    const id = s.server.find('doc.txt')!.id;
    // Opened, so its content is here. The editor renames it and writes a new file under the name.
    s.disk.editInPlace('r1', 'doc.txt', 'v2');
    await s.sync();
    s.disk.moveUser('r1', 'doc.txt', 'doc.bak');
    s.disk.write('r1', 'doc.txt', 'v3');
    await s.sync();
    await s.sync();
    expect(s.server.listing()).toEqual(['doc.bak', 'doc.txt']);
    expect(s.server.find('doc.txt')!.id).toBe(id);
    expect(['doc.bak', 'doc.txt'].map((path) => s.server.content(s.server.find(path)!.id))).toEqual(['v2', 'v3']);
    expect(s.disk.node('r1', 'doc.txt').placeholder).toMatchObject({ identity: id, inSync: true });
  });

  it('says once per file that the drive held one back, until the engine stops', async () => {
    const s = await setup({ drive: true });
    const emit = (path: string) => { for (const listener of [...s.disk.heldBackListeners]) listener({ rootId: 'r1', path }); };
    emit('a.lnk');
    emit('a.lnk');
    emit('b.lnk');
    expect(s.engine.activity.map((entry) => [entry.path, entry.messageKey, entry.account])).toEqual([['b.lnk', 'errors.shortcut', 'a1'], ['a.lnk', 'errors.shortcut', 'a1']]);
    s.engine.stop();
    expect(s.disk.heldBackListeners.size).toBe(0);
  });

  it("forgets a file it couldn't upload once it's gone from here", async () => {
    const s = await setup({ server: { maxSizeUpload: 10 } });
    s.disk.write('r1', 'huge.bin', 'x'.repeat(20));
    await s.sync();
    expect(s.engine.status().r1.cantSync).toHaveLength(1);
    s.disk.deleteUser('r1', 'huge.bin');
    await s.sync();
    expect(s.engine.status().r1.cantSync).toEqual([]);
  });

  it('writes a downloaded file in pieces and leaves nothing half written', async () => {
    const big = new Uint8Array(2_600_000).map((_, i) => i % 251);
    const s = await setup({ seed: (server) => server.file('big.bin', server.find('Sync')!.id, big) });
    const node = s.disk.node('r1', 'big.bin');
    expect(node.data?.length).toBe(big.length);
    expect(node.data?.[2_599_999]).toBe(2_599_999 % 251);
    expect(s.disk.openWrites).toBe(0);
  });
});

describe('offline', () => {
  it('keeps the changes while the server is away and sends them when it is back', async () => {
    const s = await setup({ seed: (server, disk, rootId) => disk.write(rootId, 'a.txt', 'v1') });
    s.server.offline = true;
    s.disk.write('r1', 'a.txt', 'v2');
    s.disk.write('r1', 'b.txt', 'new');
    await s.sync();
    expect(s.engine.status().r1).toMatchObject({ state: 'offline', pending: 2 });
    // One line for the root, with how many wait (files-p3-6).
    expect(s.engine.activity[0]).toMatchObject({ kind: 'waiting', path: '', detail: '2', messageKey: 'errors.offline', account: 'a1' });
    await s.sync();
    expect(s.engine.activity.filter((entry) => entry.kind === 'waiting')).toHaveLength(1);
    s.server.offline = false;
    s.engine.retryNow();
    await s.engine.settled();
    expect(s.engine.status().r1.state).toBe('idle');
    expect(s.server.content(s.server.find('Sync/a.txt')!.id)).toBe('v2');
    expect(s.server.content(s.server.find('Sync/b.txt')!.id)).toBe('new');
  });

  it('keeps the record when an upload breaks off, and finishes it later', async () => {
    const s = await setup();
    s.disk.write('r1', 'u.txt', 'up');
    s.server.failUploads = 1;
    await s.sync();
    expect(s.engine.status().r1.state).toBe('offline');
    s.engine.retryNow();
    await s.engine.settled();
    expect(remoteUnder(s.server)).toEqual(['u.txt']);
  });
});

describe('before a root stops (files-p3-2)', () => {
  it('names what waits here, uploads it, and says done once nothing waits', async () => {
    const s = await setup({ seed: (server, disk, rootId) => disk.write(rootId, 'a.txt', 'v1') });
    s.server.offline = true;
    s.disk.write('r1', 'a.txt', 'v2');
    s.disk.write('r1', 'Docs/b.txt', 'new');
    s.disk.write('r1', 'desktop.ini', '[x]');
    expect((await s.engine.pendingHere('r1'))?.sort()).toEqual(['Docs/b.txt', 'a.txt']);
    const seen: number[] = [];
    expect(await s.engine.flushRoot('r1', { onProgress: (waiting) => seen.push(waiting.length) })).toBe('offline');
    expect(seen).toEqual([2, 2]);
    s.server.offline = false;
    expect(await s.engine.flushRoot('r1')).toBe('done');
    expect(s.server.content(s.server.find('Sync/a.txt')!.id)).toBe('v2');
    expect(s.server.content(s.server.find('Sync/Docs/b.txt')!.id)).toBe('new');
    expect(await s.engine.pendingHere('r1')).toEqual([]);
  });

  it('gives up on a file the server will never take, and stops when asked', async () => {
    const s = await setup({ server: { maxSizeUpload: 10 } });
    s.disk.write('r1', 'huge.bin', 'x'.repeat(20));
    expect(await s.engine.flushRoot('r1')).toBe('stuck');
    expect(await s.engine.pendingHere('r1')).toEqual(['huge.bin']);
    const abort = new AbortController();
    abort.abort();
    expect(await s.engine.flushRoot('r1', { signal: abort.signal })).toBe('cancelled');
    expect(await s.engine.flushRoot('nope')).toBe('gone');
  });

  it("the drive: only what was written here waits, not placeholders or files opened", async () => {
    const s = await setup({ drive: true, seed: (server) => { server.file('online.txt', null, 'online'); server.file('opened.txt', null, 'opened'); server.file('edited.txt', null, 'v1'); } });
    const request = s.disk.requestFetch('r1', 'opened.txt');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(s.disk.fetchFailed.has(request.fetchId)).toBe(false);
    s.server.offline = true;
    s.disk.write('r1', 'edited.txt', 'v2');
    s.disk.write('r1', 'made here.txt', 'new');
    expect((await s.engine.pendingHere('r1'))?.sort()).toEqual(['edited.txt', 'made here.txt']);
  });
});

describe('changes in Files', () => {
  it('reads FileNode/changes, and lists everything again only when the server cannot say', async () => {
    const s = await setup({ seed: (server, disk, rootId) => disk.write(rootId, 'a.txt', 'a') });
    const fullListings = () => s.server.calls.filter(([name, args]) => name === 'FileNode/get' && (args as { ids: unknown }).ids === null).length;
    const before = fullListings();
    s.server.file('b.txt', s.server.find('Sync')!.id, 'b');
    s.engine.remoteChanged('a1');
    await new Promise((resolve) => setTimeout(resolve, 20));
    await s.engine.settled();
    expect(s.disk.read('r1', 'b.txt')).toBe('b');
    expect(fullListings()).toBe(before);
    s.server.file('c.txt', s.server.find('Sync')!.id, 'c');
    s.server.account().coll.truncatedBelow = s.server.account().coll.log.length;
    s.engine.remoteChanged('a1');
    await new Promise((resolve) => setTimeout(resolve, 20));
    await s.engine.settled();
    expect(s.disk.read('r1', 'c.txt')).toBe('c');
    expect(fullListings()).toBe(before + 1);
  });

  it('ignores changes outside the pair', async () => {
    const s = await setup();
    const passes = s.server.calls.length;
    s.server.file('elsewhere.txt', null, 'x');
    s.engine.remoteChanged('a1');
    await new Promise((resolve) => setTimeout(resolve, 20));
    await s.engine.settled();
    // One /changes and one get of the new node, and no pass of the root.
    expect(s.server.calls.length - passes).toBe(2);
  });

  it('says so when the paired folder is gone from Files, and deletes nothing', async () => {
    const s = await setup({ seed: (server, disk, rootId) => disk.write(rootId, 'a.txt', 'a') });
    s.server.destroyTree(s.server.find('Sync')!.id);
    await s.sync();
    expect(s.engine.status().r1).toMatchObject({ state: 'error', errorKey: 'errors.not_found' });
    expect(s.disk.listing('r1')).toEqual(['a.txt']);
  });
});

describe('pause', () => {
  it('does nothing while paused and catches up on resume', async () => {
    const s = await setup();
    await s.engine.setPaused('r1', true);
    s.disk.write('r1', 'while-paused.txt', 'p');
    await s.sync();
    expect(s.engine.status().r1.state).toBe('paused');
    expect(remoteUnder(s.server)).toEqual([]);
    await s.engine.setPaused('r1', false);
    await s.engine.settled();
    expect(remoteUnder(s.server)).toEqual(['while-paused.txt']);
  });

  it('runs nothing while the app is locked, and loses no record', async () => {
    const s = await setup({ seed: (server, disk, rootId) => disk.write(rootId, 'a.txt', 'a') });
    const record = s.disk.states.get('r1');
    s.disk.locked = true;
    await s.sync();
    expect(s.disk.states.get('r1')).toBe(record);
    s.disk.locked = false;
    s.disk.emit('r1', null);
    await s.engine.settled();
    s.disk.write('r1', 'b.txt', 'b');
    await s.sync();
    expect(remoteUnder(s.server)).toEqual(['a.txt', 'b.txt']);
  });
});

describe('the drive', () => {
  async function drive(seed?: (server: FakeServer) => void) {
    return setup({ drive: true, seed: (server) => seed?.(server) });
  }

  it('places every node of the account but the trash, and downloads nothing', async () => {
    const s = await drive((server) => {
      const docs = server.folder('Docs');
      server.file('a.txt', docs.id, 'aaa');
      server.file('top.txt', null, 'top');
      const trash = server.folder('.Trash');
      server.file('old.txt', trash.id, 'old');
    });
    expect(s.disk.listing('r1')).toEqual(['Docs/', 'Docs/a.txt', 'top.txt']);
    expect(s.disk.node('r1', 'Docs/a.txt').placeholder).toMatchObject({ identity: s.server.find('Docs/a.txt')!.id, hydrated: false, inSync: true });
    expect(s.server.downloads).toEqual([]);
    expect(s.engine.items('a1')[s.server.find('Docs/a.txt')!.id]).toBe('online-only');
  });

  it('streams a file opened in Explorer from where Windows asked, to the end', async () => {
    const content = new Uint8Array(3 * 1024 * 1024).map((_, i) => i % 199);
    const s = await drive((server) => server.file('big.bin', null, content));
    const request = s.disk.requestFetch('r1', 'big.bin', 10_000);
    expect(request.offset).toBe(8192);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const got = s.disk.suppliedBytes(request.fetchId);
    expect(got.length).toBe(content.length - 8192);
    expect(got[0]).toBe(content[8192]);
    expect(got.at(-1)).toBe(content.at(-1));
    expect(s.disk.fetchFailed.size).toBe(0);
  });

  it('stops streaming when the fetch is cancelled, and fails one it cannot answer', async () => {
    const content = new Uint8Array(4 * 1024 * 1024);
    const s = await drive((server) => { server.file('big.bin', null, content); server.file('gone.txt', null, 'g'); });
    s.server.partBytes = 64 * 1024;
    s.disk.refuseSupplyAfter = 1024 * 1024;
    const request = s.disk.requestFetch('r1', 'big.bin');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(s.disk.suppliedBytes(request.fetchId).length).toBe(1024 * 1024);
    // Cancelled while the download runs: the rest isn't fetched, and nothing is failed.
    s.disk.refuseSupplyAfter = null;
    let second = '';
    let parts = 0;
    s.server.onPart = () => {
      parts += 1;
      if (parts === 2) s.disk.cancelFetch(second);
    };
    second = s.disk.requestFetch('r1', 'big.bin').fetchId;
    await new Promise((resolve) => setTimeout(resolve, 50));
    s.server.onPart = null;
    expect(parts).toBeLessThan(5);
    expect(s.disk.suppliedBytes(second).length).toBeLessThan(content.length);
    expect(s.disk.fetchFailed.has(second)).toBe(false);
    // Deleted in Files meanwhile.
    s.server.destroyTree(s.server.find('gone.txt')!.id);
    const third = s.disk.requestFetch('r1', 'gone.txt');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(s.disk.fetchFailed.get(third.fetchId)).toBe('missing');
  });

  it('knows what "Always keep on this device" covers: its own pin, or a folder\'s above unless it has its own (files-p3-8)', async () => {
    const s = await drive((server) => {
      const docs = server.folder('Docs');
      server.file('a.txt', docs.id, 'a');
      server.file('b.txt', docs.id, 'b');
      server.file('c.txt', null, 'c');
    });
    s.disk.node('r1', 'Docs').placeholder!.pin = 'pinned';
    s.disk.node('r1', 'Docs/b.txt').placeholder!.pin = 'unpinned';
    await s.sync();
    const kept = Object.keys(s.engine.keptOnDevice('a1')).sort();
    expect(kept).toEqual([s.server.find('Docs')!.id, s.server.find('Docs/a.txt')!.id].sort());
  });

  it('updates a placeholder when the file changed in Files', async () => {
    const s = await drive((server) => server.file('a.txt', null, 'v1'));
    s.server.edit(s.server.find('a.txt')!.id, 'version two');
    await s.sync();
    expect(s.disk.driveCalls.filter((call) => call.call === 'update')).toEqual([{ call: 'update', args: ['r1', 'a.txt', true] }]);
    expect(s.disk.node('r1', 'a.txt')).toMatchObject({ size: 11, placeholder: { hydrated: false, inSync: true } });
  });

  it('marks an online-only file in sync again after an attribute change, and leaves it online-only', async () => {
    const s = await drive((server) => server.file('a.txt', null, 'v1'));
    await s.sync();
    s.disk.loseSyncMark('r1', 'a.txt');
    await s.sync();
    expect(s.disk.node('r1', 'a.txt').placeholder).toMatchObject({ hydrated: false, inSync: true });
    expect(s.server.uploads).toEqual([]);
  });

  it.each([['online-only', false], ['opened', true]])('updates an %s file that lost its in-sync mark when it changed in Files', async (_state, opened) => {
    const s = await drive((server) => server.file('a.txt', null, 'v1'));
    await s.sync();
    const node = s.disk.node('r1', 'a.txt');
    if (opened) {
      node.data = new TextEncoder().encode('v1');
      node.placeholder!.hydrated = true;
    }
    s.disk.loseSyncMark('r1', 'a.txt');
    s.server.edit(s.server.find('a.txt')!.id, 'version two');
    await s.sync();
    expect(s.disk.node('r1', 'a.txt')).toMatchObject({ size: 11, placeholder: { hydrated: false, inSync: true } });
    expect(s.disk.listing('r1')).toEqual(['a.txt']);
  });

  it.each(['before', 'after'])('keeps an edit made right %s the lost in-sync mark is set again', async (when) => {
    const s = await drive((server) => server.file('a.txt', null, 'v1'));
    await s.sync();
    s.disk.loseSyncMark('r1', 'a.txt');
    const controls = s.disk.drive!;
    const mark = controls.markInSync;
    let edited = false;
    const edit = () => {
      if (edited) return;
      edited = true;
      s.disk.editInPlace('r1', 'a.txt', 'here');
    };
    controls.markInSync = async (...args) => {
      if (when === 'before') edit();
      const result = await mark(...args);
      edit();
      return result;
    };
    const id = s.server.find('a.txt')!.id;
    s.server.edit(id, 'there');
    await s.sync();
    await s.sync();
    expect(edited).toBe(true);
    const copy = s.disk.listing('r1').find((path) => path.includes('(conflict, Laptop,'))!;
    expect(s.server.content(id)).toBe('there');
    expect(s.server.content(s.server.find(copy)!.id)).toBe('here');
  });

  it('uploads a file made in Explorer and marks it in sync', async () => {
    const s = await drive();
    s.disk.write('r1', 'new.txt', 'from explorer');
    await s.sync();
    const node = s.server.find('new.txt')!;
    expect(s.server.content(node.id)).toBe('from explorer');
    expect(s.disk.node('r1', 'new.txt').placeholder).toMatchObject({ identity: node.id, inSync: true });
  });

  it('uploads a file made in Explorer inside a placed folder, next to a file opened there', async () => {
    const s = await drive((server) => { const docs = server.folder('Docs'); server.file('seen.txt', docs.id, 'seen'); });
    const request = s.disk.requestFetch('r1', 'Docs/seen.txt');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(s.disk.fetchFailed.has(request.fetchId)).toBe(false);
    s.disk.write('r1', 'Docs/new.txt', 'from explorer');
    await s.sync();
    const node = s.server.find('Docs/new.txt');
    expect(node && s.server.content(node.id)).toBe('from explorer');
  });

  it('takes a save over a placeholder as an edit here', async () => {
    const s = await drive((server) => server.file('doc.txt', null, 'v1'));
    const id = s.server.find('doc.txt')!.id;
    s.disk.write('r1', 'doc.txt', 'saved over');
    await s.sync();
    expect(s.server.content(id)).toBe('saved over');
    expect(s.disk.node('r1', 'doc.txt').placeholder).toMatchObject({ identity: id, inSync: true });
  });

  it('keeps both when a file edited here also changed in Files', async () => {
    const s = await drive((server) => server.file('doc.txt', null, 'v1'));
    const id = s.server.find('doc.txt')!.id;
    s.disk.write('r1', 'doc.txt', 'here');
    s.server.edit(id, 'there');
    await s.sync();
    const copy = s.disk.listing('r1').find((path) => path.includes('(conflict, Laptop,'))!;
    expect(s.server.content(id)).toBe('there');
    expect(s.disk.node('r1', 'doc.txt').placeholder).toMatchObject({ identity: id, hydrated: false });
    expect(s.server.content(s.server.find(copy)!.id)).toBe('here');
  });

  it('finds a placeholder moved in Explorer by its identity', async () => {
    const s = await drive((server) => { server.folder('A'); server.file('f.txt', null, 'f'); });
    const id = s.server.find('f.txt')!.id;
    s.disk.moveUser('r1', 'f.txt', 'A/g.txt');
    await s.sync();
    expect(s.server.find('A/g.txt')!.id).toBe(id);
    expect(s.server.uploads).toEqual([]);
  });

  it('starts afresh when its folder came back empty', async () => {
    const s = await drive((server) => server.file('a.txt', null, 'a'));
    s.disk.trees.set('r1', new Map());
    await s.sync();
    expect(s.disk.listing('r1')).toEqual(['a.txt']);
    expect(s.server.listing()).toEqual(['a.txt']);
  });
});

describe('coverage', () => {
  it('maps a node to its root and path', async () => {
    const s = await setup({ seed: (server, disk, rootId) => disk.write(rootId, 'Docs/a.txt', 'a') });
    const id = s.server.find('Sync/Docs/a.txt')!.id;
    expect(s.engine.coverage('a1', id)).toEqual({ rootId: 'r1', kind: 'folder', path: 'Docs/a.txt' });
    expect(s.engine.coverage('a1', s.server.find('Sync')!.id)).toEqual({ rootId: 'r1', kind: 'folder', path: '' });
    expect(s.engine.coverage('a2', id)).toBeNull();
    expect(s.engine.items('a1')[id]).toBe('synced');
  });
});
