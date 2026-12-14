import { generateDemoId } from './demo-utils';
import { DEMO_ASSETS } from './fixtures/assets';
import { GONOGO_INVITE_BLOB } from './fixtures/emails';
import { createGoNoGoInvitationIcs } from './fixtures/calendars';
import { createSpreehostInvoiceXml, INVOICE_BLOB } from './fixtures/invoice';
import { withBasePath } from '@/lib/browser-navigation';
import { toInertBlob } from '@/lib/file-preview';
import { buildDemoEml, demoEmlEmailId } from './demo-eml';
import { DemoDomain } from './demo-domain';

// Fixture blobs with real bytes behind them, served from public/demo/ (see
// fixtures/assets.ts for the list and the licences). Any other blob id falls
// back to a text placeholder.
const DEMO_BLOB_ASSETS: Record<string, string> = Object.fromEntries(
  Object.entries(DEMO_ASSETS).map(([blobId, asset]) => [blobId, asset.path]),
);

export class DemoBlobs extends DemoDomain {
  // ── Blobs ─────────────────────────────────────────────────────

  async uploadBlob(
    file: File,
    opts?: { onProgress?: (loaded: number, total: number) => void; signal?: AbortSignal },
  ): Promise<{ blobId: string; size: number; type: string }> {
    if (opts?.signal?.aborted) {
      throw new DOMException('Upload aborted', 'AbortError');
    }
    opts?.onProgress?.(0, file.size);
    const blobId = generateDemoId('blob');
    this.host.blobStore.set(blobId, file);
    opts?.onProgress?.(file.size, file.size);
    return { blobId, size: file.size, type: file.type };
  }

  async importEmail(): Promise<string | null> {
    return generateDemoId('email');
  }

  async sendReadReceipt(): Promise<void> {
    // Demo mode: no real network send.
  }

  getBlobDownloadUrl(blobId: string): string {
    return `data:application/octet-stream;demo-blob=${blobId}`;
  }

  async fetchBlob(blobId: string): Promise<Blob> {
    const stored = this.host.blobStore.get(blobId);
    if (stored) return stored;
    if (blobId === GONOGO_INVITE_BLOB) {
      return new Blob([createGoNoGoInvitationIcs()], { type: 'text/calendar; method=REQUEST' });
    }
    // Built on fetch so its dates follow the clock (fixtures/invoice.ts).
    if (blobId === INVOICE_BLOB) return new Blob([createSpreehostInvoiceXml()], { type: 'application/xml' });
    const emlOf = demoEmlEmailId(blobId);
    const emlEmail = emlOf ? this.data.emails.find((e) => e.id === emlOf) : undefined;
    if (emlEmail) return new Blob([buildDemoEml(emlEmail)], { type: 'message/rfc822' });
    const asset = DEMO_BLOB_ASSETS[blobId];
    if (asset) {
      try {
        const res = await fetch(withBasePath(asset));
        if (res.ok) {
          const blob = await res.blob();
          this.host.blobStore.set(blobId, blob);
          return blob;
        }
      } catch {
        // Fall through to the placeholder.
      }
    }
    return new Blob(['[Demo placeholder content]'], { type: 'text/plain' });
  }

  async fetchBlobAsObjectUrl(blobId: string): Promise<string> {
    const blob = await this.host.api.fetchBlob(blobId);
    return URL.createObjectURL(toInertBlob(blob));
  }

  async fetchBlobArrayBuffer(blobId: string): Promise<ArrayBuffer> {
    const blob = await this.host.api.fetchBlob(blobId);
    return blob.arrayBuffer();
  }

  async downloadBlob(blobId: string, name?: string): Promise<void> {
    const blob = await this.host.api.fetchBlob(blobId);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name || 'download';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
}
