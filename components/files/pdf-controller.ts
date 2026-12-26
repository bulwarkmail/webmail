import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";
import type { EventBus, PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import { loadPdfViewer, pdfDataUrls } from "@/lib/pdfjs";
import { gatePageLinks } from "@/lib/link-gate-holder";
import { gateLinkClick } from "@/lib/plugin-hook-result";

export interface PdfState {
  status: "loading" | "ready" | "password" | "broken";
  /** The password given last did not open it. */
  wrongPassword: boolean;
  page: number;
  pages: number;
  /** Matches of the search: the one on screen and how many there are. Null without a search. */
  found: { current: number; total: number; searching: boolean } | null;
  searchOpen: boolean;
}

export interface PdfOpenOptions {
  /** Links lead nowhere: the file is from a message reported as phishing. */
  linksOff?: boolean;
  /** Saves a file attached inside the PDF. Left out where downloads are turned off. */
  onSaveAttachment?: (data: Uint8Array, name: string) => void;
  pageLabel: (page: number) => string;
}

const START: PdfState = { status: "loading", wrongPassword: false, page: 1, pages: 0, found: null, searchOpen: false };
/** Below this the page takes the whole width, as on a phone. */
const NARROW_PX = 600;
const MAX_SCALE = 5;
/** Phones and tablets run out of canvas memory; the part on screen is drawn sharp by itself. */
const TOUCH_CANVAS_PIXELS = 5_242_880;
/** While a pinch or the wheel goes on, the page is stretched; it is drawn anew after this. */
const REDRAW_MS = 300;

// pdf.js' English labels, which it would put on every page: the app gives its own.
const NO_L10N = {
  getLanguage: () => "en",
  getDirection: () => "ltr",
  get: async () => "",
  translate: async () => {},
  translateOnce: async () => {},
  pause: () => {},
  resume: () => {},
  destroy: async () => {},
};

/** One open PDF: pdf.js' viewer in the page, and what the bar shows and does. */
export class PdfController {
  private state = START;
  private readonly listeners = new Set<() => void>();
  private close: (() => void) | null = null;
  private container: HTMLDivElement | null = null;
  private viewer: PDFViewer | null = null;
  private events: EventBus | null = null;
  private query = "";
  /** Tries a password while the status is "password". It goes to pdf.js alone and is kept nowhere. */
  unlock: (password: string) => void = () => {};

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  readonly get = () => this.state;
  private set(patch: Partial<PdfState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  /** Shows `blob` in `container` until the returned function is called, which frees it. */
  open(container: HTMLDivElement, pagesHost: HTMLDivElement, blob: Blob, options: PdfOpenOptions): () => void {
    this.close?.();
    const abort = new AbortController();
    const { signal } = abort;
    let task: PDFDocumentLoadingTask | null = null;
    let viewer: PDFViewer | null = null;
    let resize: ResizeObserver | null = null;
    this.query = "";
    this.container = container;
    this.set(START);

    void (async () => {
      const [{ pdfjs, viewer: parts }, data] = await Promise.all([loadPdfViewer(), blob.arrayBuffer()]);
      if (signal.aborted) return;
      let asked = false;
      task = pdfjs.getDocument({ data: new Uint8Array(data), enableXfa: false, ...pdfDataUrls(pdfjs.version) }) as PDFDocumentLoadingTask;
      // Asked again after a wrong one, until it opens or the preview closes.
      task.onPassword = (answer: (password: string) => void) => {
        if (signal.aborted) return;
        this.unlock = (password) => {
          this.set({ status: "loading" });
          answer(password);
        };
        this.set({ status: "password", wrongPassword: asked });
        asked = true;
      };
      const doc: PDFDocumentProxy = await task.promise;
      if (signal.aborted) return;

      const events = new parts.EventBus();
      const links = new parts.PDFLinkService({ eventBus: events, externalLinkTarget: parts.LinkTarget.BLANK });
      links.externalLinkEnabled = !options.linksOff;
      const find = new parts.PDFFindController({ eventBus: events, linkService: links });
      const narrow = container.clientWidth < NARROW_PX;
      container.dataset.pdfView = narrow ? "narrow" : "";
      viewer = new parts.PDFViewer({
        container,
        viewer: pagesHost,
        eventBus: events,
        linkService: links,
        findController: find,
        // What a form holds is drawn. Fields to type in would lose it: neither Print nor Download has it.
        annotationMode: pdfjs.AnnotationMode.ENABLE,
        annotationEditorMode: pdfjs.AnnotationEditorType.DISABLE,
        removePageBorders: narrow,
        maxCanvasPixels: window.matchMedia?.("(pointer: coarse)").matches ? TOUCH_CANVAS_PIXELS : undefined,
        l10n: NO_L10N,
        downloadManager: options.onSaveAttachment
          ? { openOrDownloadData: (bytes: Uint8Array, name: string) => options.onSaveAttachment?.(bytes, name) }
          : null,
        abortSignal: signal,
      } as unknown as ConstructorParameters<typeof parts.PDFViewer>[0]) as PDFViewer;
      const shown = viewer;
      links.setViewer(shown);
      this.viewer = shown;
      this.events = events;

      // A link in a page opens as one in a mail does, past the link checks.
      // Pages get their links as they are drawn.
      for (const type of ["click", "auxclick"] as const) pagesHost.addEventListener(type, gateLinkClick, { capture: true, signal });
      events.on("annotationlayerrendered", () => gatePageLinks(pagesHost));

      events.on("pagesinit", () => {
        shown.currentScaleValue = "page-width";
        container.scrollTop = 0;
        for (const page of pagesHost.querySelectorAll<HTMLElement>(".page")) {
          page.setAttribute("aria-label", options.pageLabel(Number(page.dataset.pageNumber)));
        }
        this.set({ status: "ready", pages: doc.numPages, page: 1 });
      });
      events.on("pagechanging", ({ pageNumber }: { pageNumber: number }) => this.set({ page: pageNumber }));
      const count = ({ matchesCount, state }: { matchesCount: { current: number; total: number }; state?: number }) => {
        if (!this.query) return;
        const searching = state === undefined ? !!this.state.found?.searching && matchesCount.total === 0 : state === parts.FindState.PENDING;
        this.set({ found: { ...matchesCount, searching } });
      };
      events.on("updatefindmatchescount", count);
      events.on("updatefindcontrolstate", count);

      shown.setDocument(doc);
      links.setDocument(doc, null);

      // A page fitted to the width stays fitted; a zoom the reader chose stays, too.
      let width = container.clientWidth;
      if (typeof ResizeObserver !== "undefined") {
        resize = new ResizeObserver(() => {
          // Zero: the tab went behind another one.
          if (!container.clientWidth || container.clientWidth === width) return;
          width = container.clientWidth;
          const fitted = shown.currentScaleValue;
          if (fitted && Number.isNaN(Number(fitted))) shown.currentScaleValue = fitted;
          shown.update();
        });
        resize.observe(container);
      }
      this.listenForGestures(container, signal);
    })().catch(() => {
      if (signal.aborted) return;
      this.set({ status: "broken" });
    });

    const close = () => {
      if (signal.aborted) return;
      abort.abort();
      resize?.disconnect();
      if (viewer) {
        viewer.setDocument(null as unknown as PDFDocumentProxy);
        viewer.linkService.setDocument(null as unknown as PDFDocumentProxy, null);
      }
      // Its worker goes with it, and the memory of both.
      void task?.destroy().catch(() => {});
      if (this.close === close) {
        this.close = null;
        this.viewer = null;
        this.events = null;
        this.container = null;
      }
    };
    this.close = close;
    return close;
  }

  goTo(page: number) {
    if (this.viewer && page >= 1 && page <= this.state.pages) this.viewer.currentPageNumber = page;
  }

  zoom(direction: 1 | -1) {
    if (!this.viewer) return;
    if (direction > 0 && this.viewer.currentScale < MAX_SCALE) this.viewer.increaseScale();
    else if (direction < 0) this.viewer.decreaseScale();
  }

  /** As it was opened. */
  fitWidth() {
    if (this.viewer) this.viewer.currentScaleValue = "page-width";
  }

  focus() {
    this.container?.focus({ preventScroll: true });
  }

  openSearch() {
    if (this.state.status === "ready") this.set({ searchOpen: true });
  }

  closeSearch() {
    this.query = "";
    this.events?.dispatch("findbarclose", { source: this });
    this.set({ searchOpen: false, found: null });
    this.focus();
  }

  search(query: string) {
    this.query = query;
    this.set({ found: query ? { current: 0, total: 0, searching: true } : null });
    this.find("");
  }

  nextMatch(back = false) {
    if (this.query) this.find("again", back);
  }

  private find(type: "" | "again", back = false) {
    this.events?.dispatch("find", {
      source: this, type, query: this.query, caseSensitive: false, entireWord: false,
      highlightAll: true, findPrevious: back, matchDiacritics: false,
    });
  }

  /** A key of the viewer, wherever in the preview the focus is. True when it did something. */
  key(e: KeyboardEvent): boolean {
    const { container, viewer } = this;
    if (!container || !viewer || this.state.status !== "ready" || e.altKey) return false;
    const command = e.ctrlKey || e.metaKey;
    if (command && !e.shiftKey && e.key.toLowerCase() === "f") {
      this.openSearch();
      return true;
    }
    if (command && e.key.toLowerCase() === "g" && this.query) {
      this.nextMatch(e.shiftKey);
      return true;
    }
    const target = e.target instanceof HTMLElement ? e.target : null;
    if (target?.closest("input, textarea, select, [contenteditable=true]")) return false;
    if (e.key === "+" || e.key === "=") this.zoom(1);
    else if (e.key === "-") this.zoom(-1);
    else if (e.key === "0") this.fitWidth();
    else if (command || e.shiftKey) return false;
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      // A page wider than the window moves; else the arrows are the frame's.
      if (container.scrollWidth <= container.clientWidth + 1) return false;
      container.scrollBy({ left: e.key === "ArrowLeft" ? -60 : 60 });
    } else if (container.contains(target)) {
      // The browser scrolls what has the focus.
      return false;
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") container.scrollBy({ top: e.key === "ArrowUp" ? -60 : 60 });
    else if (e.key === "PageUp" || e.key === "PageDown") container.scrollBy({ top: (e.key === "PageUp" ? -0.9 : 0.9) * container.clientHeight });
    else if (e.key === "Home") container.scrollTo({ top: 0 });
    else if (e.key === "End") container.scrollTo({ top: container.scrollHeight });
    else return false;
    return true;
  }

  /** Zooms by `factor` with the point under the pointer staying where it is. */
  private zoomAt(factor: number, x: number, y: number, least = 0.25) {
    const { container, viewer } = this;
    if (!container || !viewer) return;
    const now = viewer.currentScale;
    const scaleFactor = Math.min(MAX_SCALE, Math.max(least, now * factor)) / now;
    if (Math.abs(scaleFactor - 1) < 0.005) return;
    const box = container.getBoundingClientRect();
    viewer.updateScale({
      drawingDelay: REDRAW_MS,
      scaleFactor,
      origin: [x - box.left + container.offsetLeft, y - box.top + container.offsetTop],
    });
  }

  private fitScale(): number {
    const { container, viewer } = this;
    const page = viewer?.getPageView(this.state.page - 1) as { width: number; scale: number } | undefined;
    return container && page?.width ? Math.min(1, (container.clientWidth / page.width) * page.scale) : 0.25;
  }

  /** Ctrl and the wheel (a trackpad's pinch), two fingers, and a double tap. */
  private listenForGestures(container: HTMLDivElement, signal: AbortSignal) {
    container.addEventListener("wheel", (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const delta = e.deltaMode === 0 ? e.deltaY : e.deltaY * 30;
      this.zoomAt(Math.exp(-Math.max(-60, Math.min(60, delta)) / 300), e.clientX, e.clientY);
    }, { signal, passive: false });

    const spread = (e: TouchEvent) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY) || 1;
    let from = 0;
    let pinched = false;
    let tap = { at: 0, x: 0, y: 0 };
    container.addEventListener("touchstart", (e) => {
      if (e.touches.length !== 2) return;
      from = spread(e);
      pinched = true;
    }, { signal, passive: true });
    container.addEventListener("touchmove", (e) => {
      if (!from || e.touches.length !== 2) return;
      e.preventDefault();
      const now = spread(e);
      if (Math.abs(now / from - 1) < 0.02) return;
      this.zoomAt(now / from, (e.touches[0].clientX + e.touches[1].clientX) / 2, (e.touches[0].clientY + e.touches[1].clientY) / 2, this.fitScale());
      from = now;
    }, { signal, passive: false });
    container.addEventListener("touchend", (e) => {
      if (e.touches.length < 2) from = 0;
      if (e.touches.length > 0) return;
      if (pinched) {
        pinched = false;
        return;
      }
      const touch = e.changedTouches[0];
      const twice = e.timeStamp - tap.at < 300 && Math.hypot(touch.clientX - tap.x, touch.clientY - tap.y) < 30;
      tap = twice ? { at: 0, x: 0, y: 0 } : { at: e.timeStamp, x: touch.clientX, y: touch.clientY };
      if (!twice || !this.viewer) return;
      e.preventDefault();
      const fit = this.fitScale();
      if (this.viewer.currentScale > fit * 1.1) this.fitWidth();
      else this.zoomAt(2, touch.clientX, touch.clientY);
    }, { signal, passive: false });
  }
}
