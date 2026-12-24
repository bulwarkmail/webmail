import { Extension } from "@tiptap/core";

/**
 * Keeps an IME's composition going when Backspace shortens it (#2319).
 *
 * ProseMirror reports the shortened text to the key handlers as a Backspace.
 * Tiptap's shortcuts don't handle it there, but dispatch their transaction all
 * the same: it changes nothing, yet makes the editor draw the text as it was
 * before the key, and the browser then commits what was being composed. Such
 * an empty transaction is dropped (https://github.com/ueberdosis/tiptap/issues/8626).
 */
export const ImeComposition = Extension.create({
  name: "imeComposition",

  dispatchTransaction({ transaction: tr, next }) {
    const empty = !tr.docChanged && !tr.selectionSet && !tr.storedMarksSet && !tr.scrolledIntoView && tr.isGeneric;
    if (empty && this.editor.view.composing) return;
    next(tr);
  },
});
