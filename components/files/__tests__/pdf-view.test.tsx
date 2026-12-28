import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  devices: { noDownloads: false, noPrint: false, watermark: false },
  printPdfUrl: vi.fn(async () => true),
  password: false,
}));

vi.mock('@/lib/print-pdf', () => ({ printPdfUrl: h.printPdfUrl }));
vi.mock('@/hooks/use-device-policy', () => ({ useDevicePolicy: () => h.devices, useStrictestDevices: () => h.devices }));

// pdf.js without its drawing: what the bar and the messages hang on.
vi.mock('@/lib/pdfjs', () => {
  class EventBus {
    private readonly on_: Record<string, ((e: unknown) => void)[]> = {};
    on(name: string, listener: (e: unknown) => void) { (this.on_[name] ??= []).push(listener); }
    dispatch(name: string, event: unknown) { for (const listener of this.on_[name] ?? []) listener(event); }
  }
  class PDFLinkService { externalLinkEnabled = true; setViewer() {} setDocument() {} }
  class PDFViewer {
    currentScaleValue = '';
    linkService: PDFLinkService;
    constructor(private readonly options: { eventBus: EventBus; linkService: PDFLinkService }) { this.linkService = options.linkService; }
    setDocument(doc: unknown) { if (doc) queueMicrotask(() => this.options.eventBus.dispatch('pagesinit', {})); }
    update() {}
  }
  return {
    pdfDataUrls: () => ({}),
    loadPdfViewer: async () => ({
      pdfjs: {
        version: '1', AnnotationMode: { ENABLE: 1 }, AnnotationEditorType: { DISABLE: -1 },
        // Asks until it is given "right", as pdf.js does.
        getDocument: () => {
          const task = { onPassword: (_answer: (password: string) => void) => {}, destroy: async () => {}, promise: null as unknown };
          task.promise = h.password
            ? new Promise((resolve) => {
              const ask = () => task.onPassword((password) => { if (password === 'right') resolve({ numPages: 12 }); else ask(); });
              queueMicrotask(ask);
            })
            : Promise.resolve({ numPages: 12 });
          return task;
        },
      },
      viewer: { EventBus, PDFLinkService, PDFViewer, PDFFindController: class {}, LinkTarget: { BLANK: 2 }, FindState: { PENDING: 3 } },
    }),
  };
});

import { FilePreviewModal } from '../file-preview-modal';
import { uiHooks } from '@/lib/plugin-hooks';

const show = (props: Partial<React.ComponentProps<typeof FilePreviewModal>> = {}) => render(
  <FilePreviewModal
    name="Offer 2026.pdf"
    onClose={() => {}}
    onDownload={() => {}}
    getFileContent={async () => ({ blob: new Blob(['%PDF-1.7'], { type: 'application/pdf' }), contentType: 'application/pdf' })}
    {...props}
  />,
);

beforeEach(() => {
  h.devices = { noDownloads: false, noPrint: false, watermark: false };
  h.password = false;
  h.printPdfUrl.mockClear();
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:pdf');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  Object.defineProperty(navigator, 'pdfViewerEnabled', { configurable: true, get: () => true });
});
afterEach(() => { vi.restoreAllMocks(); });

const pageField = () => screen.findByRole('textbox', { name: 'page' });

const inMenu = () => {
  fireEvent.click(screen.getByRole('button', { name: 'more_actions' }));
  return screen.getAllByRole('menuitem').map((item) => item.textContent);
};

it('has the zoom, the search and Download in the bar, the rest in the menu, and prints with Ctrl+P', async () => {
  show();
  await pageField();
  for (const name of ['zoom_out', 'zoom_in', 'search', 'download']) {
    expect(screen.getAllByRole('button', { name })).toHaveLength(1);
  }
  expect(fireEvent.keyDown(document.body, { key: 'p', ctrlKey: true })).toBe(false);
  expect(h.printPdfUrl).toHaveBeenCalledOnce();
  expect(inMenu()).toEqual(['fit_width', 'print', 'open_in_new_tab']);
});

it('leaves out what the organisation turned off, and Ctrl+P does nothing', async () => {
  h.devices = { noDownloads: true, noPrint: true, watermark: false };
  show();
  await pageField();
  // Nothing left for a menu.
  expect(screen.queryByRole('button', { name: 'more_actions' })).toBeNull();
  for (const name of ['print', 'open_in_new_tab', 'download']) expect(screen.queryByRole('button', { name })).toBeNull();
  // Kept from the browser too, which would print the page.
  expect(fireEvent.keyDown(document.body, { key: 'p', ctrlKey: true })).toBe(false);
  expect(h.printPdfUrl).not.toHaveBeenCalled();
});

it('names the file in the bar over a page, and in a tab leaves that to the tab', async () => {
  const { unmount } = show();
  expect(await screen.findByRole('heading', { name: 'Offer 2026.pdf' })).toBeInTheDocument();
  unmount();
  show({ layer: 'pane' });
  expect(await screen.findByRole('document', { name: 'Offer 2026.pdf' })).toBeInTheDocument();
  expect(screen.queryByText('Offer 2026.pdf')).toBeNull();
});

it('asks for the password of a PDF until it opens', async () => {
  h.password = true;
  show();
  const field = async () => screen.findByLabelText('login.password_label');
  fireEvent.change(await field(), { target: { value: 'wrong' } });
  fireEvent.click(screen.getByRole('button', { name: 'files.open' }));
  expect(await screen.findByText('settings.security.link_device.error_wrong_password')).toBeInTheDocument();
  fireEvent.change(await field(), { target: { value: 'right' } });
  fireEvent.click(screen.getByRole('button', { name: 'files.open' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
});

it('says that a PDF needs a password, with the download only where downloads are allowed', async () => {
  h.password = true;
  const { unmount } = show();
  const message = await screen.findByRole('alert');
  expect(message).toHaveTextContent('pdf_password');
  expect(message).toHaveTextContent('download');
  unmount();
  h.devices = { noDownloads: true, noPrint: false, watermark: false };
  show();
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('pdf_password'));
  expect(screen.getByRole('alert')).not.toHaveTextContent('download');
});

it('closes the search with Escape, not the preview', async () => {
  const onClose = vi.fn();
  show({ onClose });
  await pageField();
  fireEvent.keyDown(document.body, { key: 'f', ctrlKey: true });
  const field = await screen.findByRole('searchbox');
  fireEvent.keyDown(field, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('searchbox')).toBeNull());
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(onClose).toHaveBeenCalledOnce();
});

it('sends a click on a link in a page past the link checks', async () => {
  const seen: string[] = [];
  const stop = uiHooks.onBeforeExternalLink.register('check', (ctx) => { seen.push(ctx.href); return false; });
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  show();
  await pageField();
  const link = document.createElement('a');
  link.href = 'https://example.org/x';
  document.querySelector('[data-pdf-view]')!.firstElementChild!.append(link);
  expect(fireEvent.click(link)).toBe(false);
  await waitFor(() => expect(seen).toEqual(['https://example.org/x']));
  expect(open).not.toHaveBeenCalled();
  stop.dispose();
});
