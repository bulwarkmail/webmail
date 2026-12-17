// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setStoreForTests, StoreUnavailableError, type CollectionOptions } from '@/lib/shared-store';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';
import { separateFakeStore } from './shared-store-fake';

// At sign-in every plugin's bundle and signature request looks its plugin
// up in the registry, a document of megabytes (the plugins' translations).
// Each lookup used to read and parse the whole document, and Node answered
// the 62 requests one after another. The parsed registry is now kept until
// the document changes; a change made anywhere (this instance, another one
// on the shared store, a hand edit of the file) is seen on the next read.

const ENTRY = { id: 'demo', name: 'Demo', version: '1.0.0', enabled: true, permissions: ['email:read'], bundleHash: 'a'.repeat(64) };
const REGISTRY = { plugins: [ENTRY, { ...ENTRY, id: 'other' }] };

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'bw-registry-cache-'));
  vi.stubEnv('ADMIN_CONFIG_DIR', path.join(dir, 'config'));
  resetLocalStoreForTests();
  vi.resetModules();
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('bulwark.admin.pluginRegistry')];
});

afterEach(() => {
  setStoreForTests(null);
  resetLocalStoreForTests();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

async function modules() {
  const { pluginDocs } = await import('../extension-store');
  const registry = await import('../plugin-registry');
  return { pluginDocs, ...registry };
}

describe('the parsed plugin registry', () => {
  it('is parsed once for all the lookups of a sign-in', async () => {
    const { pluginDocs, getPlugin, getPluginRegistry, registryParseCount } = await modules();
    await pluginDocs().put('registry.json', JSON.stringify(REGISTRY));
    const before = registryParseCount.plugins;
    for (let i = 0; i < 62; i++) expect((await getPlugin(i % 2 ? 'demo' : 'other'))?.version).toBe('1.0.0');
    expect((await getPluginRegistry()).plugins).toHaveLength(2);
    expect(registryParseCount.plugins - before).toBe(1);
  });

  it('sees a change made through the registry at once', async () => {
    const { pluginDocs, getPlugin, updatePluginMeta } = await modules();
    await pluginDocs().put('registry.json', JSON.stringify(REGISTRY));
    expect((await getPlugin('demo'))?.enabled).toBe(true);
    await updatePluginMeta('demo', { enabled: false });
    expect((await getPlugin('demo'))?.enabled).toBe(false);
  });

  it('sees a hand edit of the file that keeps its size', async () => {
    const { pluginDocs, getPlugin } = await modules();
    await pluginDocs().put('registry.json', JSON.stringify(REGISTRY));
    expect((await getPlugin('demo'))?.version).toBe('1.0.0');
    const file = path.join(dir, 'config', 'plugins', 'registry.json');
    const text = readFileSync(file, 'utf8');
    writeFileSync(file, text.replace('"version":"1.0.0"', '"version":"2.0.0"'));
    // Same size, same inode; a later time.
    const later = new Date(Date.now() + 5000);
    utimesSync(file, later, later);
    expect((await getPlugin('demo'))?.version).toBe('2.0.0');
  });

  // Review M4: a registry that can't be read is never taken for an empty one.
  it('serves the last good copy for a document that stops parsing, and keeps no error', async () => {
    const { pluginDocs, getPluginRegistry, registryParseCount } = await modules();
    await pluginDocs().put('registry.json', JSON.stringify(REGISTRY));
    expect((await getPluginRegistry()).plugins).toHaveLength(2);
    await pluginDocs().put('registry.json', '{"plugins": [');
    expect((await getPluginRegistry()).plugins.map((p) => p.id)).toEqual(['demo', 'other']);
    // Read again, not served from a cache of the failure.
    const parsed = registryParseCount.plugins;
    expect((await getPluginRegistry()).plugins).toHaveLength(2);
    expect(registryParseCount.plugins).toBe(parsed + 1);
    // Fixed: the new document is seen.
    await pluginDocs().put('registry.json', JSON.stringify({ plugins: [ENTRY] }));
    expect((await getPluginRegistry()).plugins.map((p) => p.id)).toEqual(['demo']);
  });

  it('hands out entries a reader may change without changing the next reader\'s', async () => {
    const { pluginDocs, getPlugin, getPluginRegistry } = await modules();
    await pluginDocs().put('registry.json', JSON.stringify(REGISTRY));
    const first = await getPluginRegistry();
    first.plugins[0].enabled = false;
    first.plugins.push({ ...ENTRY, id: 'added' } as never);
    expect(() => (first.plugins[0].permissions as string[]).push('everything')).toThrow();
    const again = await getPluginRegistry();
    expect(again.plugins.map((p) => p.id)).toEqual(['demo', 'other']);
    expect((await getPlugin('demo'))?.enabled).toBe(true);
    expect((await getPlugin('demo'))?.permissions).toEqual(['email:read']);
  });

  it('sees what another instance wrote to the shared store on the next read', async () => {
    const store = separateFakeStore(path.join(dir, 'store'));
    setStoreForTests(store);
    const { pluginDocs, getPlugin, registryParseCount } = await modules();
    await pluginDocs().put('registry.json', JSON.stringify(REGISTRY));
    expect((await getPlugin('demo'))?.enabled).toBe(true);
    const parsed = registryParseCount.plugins;
    expect((await getPlugin('demo'))?.enabled).toBe(true);
    expect(registryParseCount.plugins).toBe(parsed);
    // Another replica turns it off: only the shared document changes.
    await store.collection('plugins', { local: { dir: () => '' } } as never).update('registry.json', (current) => {
      const doc = JSON.parse(current!.toString());
      doc.plugins[0].enabled = false;
      return JSON.stringify(doc);
    });
    expect((await getPlugin('demo'))?.enabled).toBe(false);
  });
});

// Registry entries from old builds carry a 16-character bundle hash, which
// is replaced by the full hash of the stored bundle (or cleared when the
// bundle is gone). A shared-store hiccup while reading the bundle (#1066)
// is not "the bundle is gone": clearing the hash then made clients skip the
// integrity check and dropped the hash from the stored registry for good.
describe('legacy short bundle hashes', () => {
  it('keeps the hash when the bundle read hits a store outage', async () => {
    const store = separateFakeStore(path.join(dir, 'store'));
    const collection = store.collection.bind(store);
    let blip = true;
    store.collection = (name: string, options: CollectionOptions) => {
      const docs = collection(name, options);
      return { ...docs, get: (id: string) => (blip && id === 'demo.js' ? Promise.reject(new StoreUnavailableError('blip')) : docs.get(id)) };
    };
    setStoreForTests(store);
    const { pluginDocs } = await import('../extension-store');
    const { getPluginRegistry } = await import('../plugin-registry');
    await pluginDocs().put('registry.json', JSON.stringify({ plugins: [{ id: 'demo', bundleHash: 'abcdef0123456789', enabled: true }] }));
    await pluginDocs().put('demo.js', 'code()');

    const registry = await getPluginRegistry();
    expect(registry.plugins[0].bundleHash).toBe('abcdef0123456789');
    blip = false;
    expect(JSON.parse((await pluginDocs().get('registry.json'))!.data.toString()).plugins[0].bundleHash).toBe('abcdef0123456789');

    // Once the store answers, the hash is fixed.
    expect((await getPluginRegistry()).plugins[0].bundleHash).toMatch(/^[0-9a-f]{64}$/);
  });
});
