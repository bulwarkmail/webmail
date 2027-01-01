import type { FileNode } from '@/lib/jmap/types';
import type { FileContentMatches, FileContentSearch } from '@/lib/jmap/files';
import { wordMatcher } from '@/lib/word-matcher';
import { generateDemoId } from './demo-utils';
import { DemoDomain } from './demo-domain';
import { subtreeIds } from '@/lib/files-trash';

export class DemoFiles extends DemoDomain {
  // ── Files (FileNode) ─────────────────────────────────────────

  getFilesAccountId(): string { return this.data.accountId; }

  async probeFileNodeSupport(): Promise<boolean> { return true; }

  async listAllFileNodes(): Promise<FileNode[]> {
    return [...this.data.fileNodes];
  }

  async listAllFileNodesAcrossAccounts(): Promise<FileNode[]> {
    return [...this.data.fileNodes];
  }

  async listAllFileNodesWithCoverage(): Promise<{ nodes: FileNode[]; answeredAccountIds: string[] }> {
    return { nodes: [...this.data.fileNodes], answeredAccountIds: [] };
  }

  async getFileNodes(ids: string[] | null): Promise<FileNode[]> {
    if (ids === null) return [...this.data.fileNodes];
    return this.data.fileNodes.filter(n => ids.includes(n.id));
  }

  /** The demo's text files are read here; there is no server that knows the others. */
  async searchFileContents(query: string, { folderId = null, limit }: FileContentSearch): Promise<FileContentMatches> {
    const nodes = this.data.fileNodes;
    const below = folderId === null ? null : subtreeIds(nodes, [folderId]);
    const matches = wordMatcher(query);
    const ids: string[] = [];
    for (const node of nodes) {
      if (!node.blobId || !/^text\/|json$/.test(node.type) || (below && !below.has(node.id))) continue;
      if (matches(await (await this.host.api.fetchBlob(node.blobId)).text())) ids.push(node.id);
    }
    return { ids: ids.slice(0, limit), hasMore: ids.length > limit, supported: true, failed: false };
  }

  async createFileDirectory(name: string, parentId: string | null): Promise<FileNode> {
    const node: FileNode = {
      id: generateDemoId('file'),
      parentId, name, type: 'd', blobId: null, size: 0,
      created: new Date().toISOString(), modified: new Date().toISOString(),
    };
    this.data.fileNodes.push(node);
    return node;
  }

  async copyBlobs(_fromAccountId: string, blobIds: string[], _toAccountId: string, _options?: { networkOnly?: boolean }): Promise<Record<string, string>> {
    // One demo store holds every account's blobs.
    return Object.fromEntries(blobIds.map((id) => [id, id]));
  }

  async createFileNode(name: string, blobId: string, type: string, size: number, parentId: string | null): Promise<FileNode> {
    const node: FileNode = {
      id: generateDemoId('file'),
      parentId, name, type, blobId, size,
      created: new Date().toISOString(), modified: new Date().toISOString(),
    };
    this.data.fileNodes.push(node);
    return node;
  }

  async updateFileNode(id: string, updates: Partial<Pick<FileNode, 'name' | 'parentId'>>): Promise<void> {
    // A rename or move leaves `modified` alone, as on Stalwart: it dates the
    // content, and a move or its Undo shouldn't make a file look edited.
    const node = this.data.fileNodes.find(n => n.id === id);
    if (node) Object.assign(node, updates);
  }

  async replaceFileNodeBlob(id: string, blobId: string): Promise<void> {
    const node = this.data.fileNodes.find(n => n.id === id);
    if (!node) throw new Error('No such file');
    const blob = this.host.blobStore.get(blobId);
    Object.assign(node, { blobId, ...(blob ? { size: blob.size } : {}), modified: new Date().toISOString() });
  }

  async updateFileNodes(updates: Record<string, Partial<Pick<FileNode, 'name' | 'parentId'>>>): Promise<{ updated: string[]; notUpdated: Record<string, string> }> {
    const updated: string[] = [];
    for (const [id, patch] of Object.entries(updates)) {
      const node = this.data.fileNodes.find(n => n.id === id);
      if (node) {
        Object.assign(node, patch);
        updated.push(id);
      }
    }
    return { updated, notUpdated: {} };
  }

  async destroyFileNodes(ids: string[]): Promise<{ destroyed: string[]; notDestroyed: string[] }> {
    // Like the server: a folder goes with everything in it (emptying the trash).
    const idSet = subtreeIds(this.data.fileNodes, ids);
    this.data.fileNodes = this.data.fileNodes.filter(n => !idSet.has(n.id));
    return { destroyed: ids, notDestroyed: [] };
  }

  async copyFileNode(id: string, newName: string, parentId: string | null): Promise<FileNode> {
    const original = this.data.fileNodes.find(n => n.id === id);
    if (!original) throw new Error('File node not found');
    return this.host.api.createFileNode(newName, original.blobId ?? '', original.type, original.size, parentId);
  }
}
