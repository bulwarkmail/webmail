import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWebDAVStore } from '../webdav-store';

// A file downloaded from the WebDAV server keeps its type, and its URL lives
// until the browser has taken the download.

let saved: Blob[];
beforeEach(() => {
  saved = [];
  URL.createObjectURL = vi.fn((blob: Blob) => { saved.push(blob); return 'blob:dav'; }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; rv:130.0) Gecko/20100101 Firefox/130.0');
});
afterEach(() => vi.restoreAllMocks());

describe('WebDAV download', () => {
  it('saves the file with its type and revokes its URL after the click task', async () => {
    const blob = new Blob(['%PDF'], { type: 'application/pdf' });
    const downloadFile = vi.fn(async () => ({ blob, filename: 'report.pdf' }));
    useWebDAVStore.setState({ webdavClient: { downloadFile } as never, currentPath: '/docs' });
    await useWebDAVStore.getState().downloadResource('report.pdf');
    expect(downloadFile).toHaveBeenCalledWith('/docs/report.pdf');
    expect(saved).toEqual([blob]);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:dav');
  });
});
