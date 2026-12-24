import { Extension } from "@tiptap/core";

/**
 * Keeps an IME's composition going when Backspace shortens it (#2319).
 *
 * ProseMirror reports the shortened text to the key handlers as a Backspace.
 * Tiptap's shortcuts don't act on it while composing, but still dispatch an
 * empty transaction: the editor redraws the text as it was before the key,
 * and the browser then commits what was being composed.
 * Drop such a no-op transaction while a composition is active.
 */
export const ImeComposition = Extension.create({
  name: "imeComposition",

  dispatchTransaction({ transaction, next }) {
    const empty = !transaction.docChanged
      && !transaction.selectionSet
      && !transaction.storedMarksSet
      && !transaction.scrolledIntoView
      && transaction.isGeneric;
    if (empty && this.editor.view.composing) return;
    next(transaction);
  },
});
