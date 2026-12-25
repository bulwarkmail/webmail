"use client";

import { Node as TiptapNode, type Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { closeHistory } from "@tiptap/pm/history";
import {
  FILE_LINKS_MARKER, fileBlockHtml, mergeFileBlocks, parseFileBlock, sameService,
  type FileBlock, type FileBlockLook, type FileBlockWords,
} from "@/lib/compose/file-links";
import { quoteStart, type OwnTextOptions } from "@/lib/plugin-sandbox/composer-own-text";
import { closeSvg } from "@/components/icons/markup";

/** The app's theme instead of the mail's fixed greys, which only suit a page of their own. */
const IN_COMPOSER: FileBlockLook = {
  line: "var(--color-border)",
  muted: "var(--color-muted-foreground)",
  button: (accent) => ({
    background: `color-mix(in srgb, ${accent} 12%, var(--color-background))`,
    text: `color-mix(in srgb, ${accent} 40%, var(--color-foreground))`,
  }),
};

const REMOVE_CSS = `
[data-remove]{display:flex;align-items:center;justify-content:center;width:32px;height:32px;margin-inline:4px -8px;padding:0;border:0;border-radius:8px;background:none;color:var(--color-muted-foreground);cursor:pointer}
[data-remove]:hover{color:var(--color-destructive)}
[data-remove]:focus-visible{outline:2px solid var(--color-primary)}`;

/**
 * The files the message links to instead of carrying them (file-links.ts),
 * as one atom at the end of the message: the editor's schema would strip the
 * block's styling. It shows the block as it goes out, with a button per file
 * that takes it out.
 */
export const LinkedFiles = TiptapNode.create<{ words: FileBlockWords; removeLabel: (name: string) => string }>({
  name: "linkedFiles",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,
  isolating: true,

  addOptions() {
    return { words: { download: "Download", summary: (count, size) => [count, size].filter(Boolean).join(", ") }, removeLabel: (name) => name };
  },

  addAttributes() {
    return { block: { default: { links: [] } as FileBlock, parseHTML: (el) => parseFileBlock(el), renderHTML: () => ({}) } };
  },

  parseHTML() {
    return [{
      tag: `div[${FILE_LINKS_MARKER}]`,
      // Without a readable file it is ordinary content, not an empty block.
      getAttrs: (el) => (parseFileBlock(el).links.length ? null : false),
    }];
  },

  renderHTML({ node }) {
    // An inert document: nothing in here may load or run in the app's own.
    const template = document.implementation.createHTMLDocument("").createElement("template");
    template.innerHTML = fileBlockHtml(node.attrs.block as FileBlock, this.options.words);
    return { dom: template.content.firstElementChild ?? template.ownerDocument.createElement("div") };
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      const dom = document.createElement("div");
      dom.className = "linked-files";
      dom.contentEditable = "false";
      // As the signature: the app's table and link styles stay out.
      const shadow = dom.attachShadow({ mode: "open" });
      let shown = node;

      const draw = () => {
        const look = { ...IN_COMPOSER, remove: this.options.removeLabel };
        shadow.innerHTML = `<style>${REMOVE_CSS}</style>${fileBlockHtml(shown.attrs.block as FileBlock, this.options.words, look)}`;
        for (const button of shadow.querySelectorAll("[data-remove]")) button.innerHTML = closeSvg(16);
      };
      draw();

      shadow.addEventListener("click", (event) => {
        const button = (event.target as Element).closest("[data-remove]");
        const pos = getPos();
        if (!button || pos == null || !editor.isEditable) return;
        const block = shown.attrs.block as FileBlock;
        const links = block.links.filter((_, index) => index !== Number(button.getAttribute("data-remove")));
        const tr = closeHistory(editor.state.tr);
        editor.view.dispatch(links.length ? tr.setNodeAttribute(pos, "block", { ...block, links }) : tr.delete(pos, pos + shown.nodeSize));
        editor.view.focus();
      });

      return {
        dom,
        ignoreMutation: () => true,
        // The links and the remove buttons work on their own; ProseMirror
        // would select the block under them.
        stopEvent: (event) => event.composedPath().some((target) => target instanceof Element && target.matches("a, button")),
        update: (updated) => {
          if (updated.type.name !== "linkedFiles") return false;
          shown = updated;
          draw();
          return true;
        },
      };
    };
  },
});

/**
 * Add files to the message's block for their service, or put one in: at the
 * end of the message, above the quoted original. One undo step. The caret
 * and the focus stay where they are, since an upload can finish while the
 * user types.
 */
export function insertFileBlock(editor: Editor, added: FileBlock, opts: OwnTextOptions = {}): boolean {
  if (editor.isDestroyed) return false;
  const { state } = editor;
  const tr = closeHistory(state.tr);
  const present: { block: FileBlock; pos: number }[] = [];
  state.doc.forEach((node: PMNode, pos) => {
    if (node.type.name === "linkedFiles" && sameService(node.attrs.block as FileBlock, added)) present.push({ block: node.attrs.block as FileBlock, pos });
  });
  if (present.length) tr.setNodeAttribute(present[0].pos, "block", mergeFileBlocks(present[0].block, added));
  else tr.insert(quoteStart(state.doc, opts) ?? state.doc.content.size, state.schema.nodes.linkedFiles.create({ block: added }));
  editor.view.dispatch(tr);
  return true;
}
