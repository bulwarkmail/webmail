import { describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/stores/auth-store';
import { useMailTransferStore } from '@/stores/mail-transfer-store';
import type { ImportProgress } from '@/lib/mail-import/engine';
import { startImport } from '../start-import';

vi.mock('@/lib/mail-import/pst-source', () => { throw new Error('Failed to load chunk'); });

describe('startImport', () => {
  it('ends the import when the Outlook reader does not load, so another one can start', async () => {
    useAuthStore.setState({
      client: { getCapabilities: () => ({}), getMaxSizeUpload: () => 0, getAccountId: () => 'acc' } as never,
      activeAccountId: 'b1',
    });
    const result = await new Promise<ImportProgress>((resolve) => {
      startImport({
        files: [{ file: new File(['!BDN'], 'x.pst'), format: 'pst' }],
        accountId: 'acc', targetMailboxId: 'in', keepFolders: false, resume: false, onEnd: resolve,
      });
    });
    expect(result.phase).toBe('failed');
    expect(result.error).toMatch(/^pst:worker:/);
    expect(useMailTransferStore.getState().job?.progress.phase).toBe('failed');
  });
});
