import { create } from 'zustand';
import type { SaveOutcome } from '@/lib/documents/editor-link';
import { documentKey, type OpenableDocument } from '@/lib/documents/types';

/** A document open in this window. */
export interface OpenDocument {
  key: string;
  doc: OpenableDocument;
  /** 'overlay': over the whole window. 'pane': over the element that shows it, a tab's or a window's. */
  place: 'overlay' | 'pane';
  /** Back closes the overlay. Mail keeps its own history and leaves this out. */
  closeOnBack?: boolean;
  pane: HTMLElement | null;
}

/** What the frame of an open document can be asked. */
export interface DocumentHandle {
  save: (timeoutMs: number) => Promise<SaveOutcome>;
  focus: () => void;
}

/** A close that waits for the user: the editor couldn't save, or doesn't say. */
export interface CloseQuestion {
  key: string;
  name: string;
  outcome: Exclude<SaveOutcome, 'saved'>;
  /** Asked in the document's own header while that is on screen; else, as when its tab or window closes, in a dialog. */
  inPlace?: boolean;
  answer: (close: boolean) => void;
}

interface OpenDocumentsState {
  documents: OpenDocument[];
  question: CloseQuestion | null;
  open: (doc: OpenableDocument, options: Pick<OpenDocument, 'place' | 'closeOnBack'>) => void;
  /** Ends its frame at once. Everything the user closes goes through requestCloseDocument. */
  close: (key: string) => void;
  attach: (key: string, pane: HTMLElement) => void;
  detach: (pane: HTMLElement) => void;
}

export const useOpenDocumentsStore = create<OpenDocumentsState>()((set, get) => ({
  documents: [],
  question: null,

  open: (doc, { place, closeOnBack }) =>
    set((s) => {
      const key = documentKey(doc);
      const before = s.documents.find((entry) => entry.key === key);
      if (before) {
        return { documents: s.documents.map((entry) => (entry === before ? { ...entry, doc: { ...entry.doc, ...doc }, place, closeOnBack } : entry)) };
      }
      return { documents: [...s.documents, { key, doc, place, closeOnBack, pane: null }] };
    }),

  close: (key) => {
    // The question about it goes with it. Left open, every later close would wait for it.
    const { question } = get();
    set((s) => ({ documents: s.documents.filter((entry) => entry.key !== key) }));
    if (question?.key === key) question.answer(true);
  },

  attach: (key, pane) => set((s) => ({ documents: s.documents.map((entry) => (entry.key === key && entry.pane !== pane ? { ...entry, pane } : entry)) })),

  detach: (pane) =>
    set((s) => (s.documents.some((entry) => entry.pane === pane)
      ? { documents: s.documents.map((entry) => (entry.pane === pane ? { ...entry, pane: null } : entry)) }
      : s)),
}));

// Kept beside the state: functions, and nobody draws from them.
const handles = new Map<string, DocumentHandle>();

export function registerDocumentHandle(key: string, handle: DocumentHandle): () => void {
  handles.set(key, handle);
  return () => {
    if (handles.get(key) === handle) handles.delete(key);
  };
}

export function documentHandle(key: string): DocumentHandle | undefined {
  return handles.get(key);
}

/** Resolves once the question on screen has its answer: one document asks at a time. */
function questionGone(): Promise<void> {
  return new Promise((resolve) => {
    const stop = useOpenDocumentsStore.subscribe((state) => {
      if (state.question) return;
      stop();
      resolve();
    });
  });
}

/** How long a close waits for the editor to say that it has saved. */
const CLOSE_SAVE_MS = 10_000;

/** Has the editor save. Where it can't, or doesn't say, the user decides whether its frame may go. */
export async function mayCloseDocument(key: string, saveMs: number, { inPlace = false }: { inPlace?: boolean } = {}): Promise<boolean> {
  const outcome = await (handles.get(key)?.save(saveMs) ?? 'saved');
  if (outcome === 'saved') return true;
  while (useOpenDocumentsStore.getState().question) await questionGone();
  const entry = useOpenDocumentsStore.getState().documents.find((candidate) => candidate.key === key);
  // Closed otherwise while another document's question was up.
  if (!entry) return true;
  const close = await new Promise<boolean>((resolve) => {
    useOpenDocumentsStore.setState({ question: { key, name: entry.doc.name, outcome, inPlace, answer: resolve } });
  });
  useOpenDocumentsStore.setState({ question: null });
  return close;
}

/** Closes that are waiting, so a second click doesn't ask twice. */
const closing = new Map<string, Promise<boolean>>();

/**
 * Closes a document once the editor has saved it. Where it can't, or doesn't say, the user
 * decides. False when the document stays open.
 */
export function requestCloseDocument(key: string, options?: { inPlace?: boolean }): Promise<boolean> {
  const running = closing.get(key);
  if (running) return running;
  const run = (async () => {
    const entry = useOpenDocumentsStore.getState().documents.find((candidate) => candidate.key === key);
    if (!entry) return true;
    if (!await mayCloseDocument(key, CLOSE_SAVE_MS, options)) return false;
    useOpenDocumentsStore.getState().close(key);
    return true;
  })().finally(() => closing.delete(key));
  closing.set(key, run);
  return run;
}
