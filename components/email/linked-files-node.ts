"use client";

import { Node as TiptapNode, type Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { closeHistory } from "@tiptap/pm/history";
import { FILE_LINKS_MARKER, fileLinksHtml, mergeFileLinks, parseFileLinks, type FileLink } from "@/lib/compose/file-links";
import { quoteStart, type OwnTextOptions } from "@/lib/plugin-sandbox/composer-own-text";
import { closeSvg } from "@/components/icons/markup";

/**
 * The files the message links to instead of carrying them (file-links.ts),
 * as one atom at the end of the message: the editor's schema would strip the
 * buttons' styling. It is drawn here with a remove button per file; the mail
 * and the draft get fileLinksHtml.
 */
export const LinkedFiles = TiptapNode.create({
  name: "linkedFiles",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,
  isolating: true,

  addOptions() {
    return { removeLabel: (name: string) => name };
  },

  addAttributes() {
    return {
      links: { default: [] as FileLink[], parseHTML: (el) => parseFileLinks(el).links, renderHTML: () => ({}) },
      label: { default: "", parseHTML: (el) => parseFileLinks(el).label, renderHTML: () => ({}) },
    };
  },

  parseHTML() {
    return [{
      tag: `div[${FILE_LINKS_MARKER}]`,
      // Without a readable file it is ordinary content, not an empty block.
      getAttrs: (el) => (parseFileLinks(el).links.length ? null : false),
    }];
  },

  renderHTML({ node }) {
    // An inert document: nothing in here may load or run in the app's own.
    const template = document.implementation.createHTMLDocument("").createElement("template");
    template.innerHTML = fileLinksHtml(node.attrs.links as FileLink[], String(node.attrs.label));
    return { dom: template.content.firstElementChild ?? template.ownerDocument.createElement("div") };
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      const dom = document.createElement("div");
      dom.className = "linked-files";
      dom.contentEditable = "false";
      let shown = node;

      const remove = (url: string) => {
        const pos = getPos();
        if (pos == null || !editor.isEditable) return;
        const links = (shown.attrs.links as FileLink[]).filter((link) => link.url !== url);
        const tr = closeHistory(editor.state.tr);
        editor.view.dispatch(links.length ? tr.setNodeAttribute(pos, "links", links) : tr.delete(pos, pos + shown.nodeSize));
        editor.view.focus();
      };

      const draw = () => {
        dom.replaceChildren(...(shown.attrs.links as FileLink[]).map((link) => {
          const row = document.createElement("div");
          row.className = "linked-files-row";
          const file = document.createElement("div");
          file.className = "linked-files-file";
          const name = document.createElement("div");
          name.className = "linked-files-name";
          name.textContent = link.name;
          file.append(name);
          if (link.details) {
            const details = document.createElement("div");
            details.className = "linked-files-details";
            details.textContent = link.details;
            file.append(details);
          }
          const download = document.createElement("a");
          download.className = "linked-files-download";
          download.href = link.url;
          download.target = "_blank";
          download.rel = "noopener noreferrer";
          download.textContent = String(shown.attrs.label);
          const button = document.createElement("button");
          button.type = "button";
          button.className = "linked-files-remove";
          button.title = this.options.removeLabel(link.name);
          button.setAttribute("aria-label", button.title);
          button.innerHTML = closeSvg(16);
          button.addEventListener("click", () => remove(link.url));
          row.append(file, download, button);
          return row;
        }));
      };
      draw();

      return {
        dom,
        ignoreMutation: () => true,
        // The link and the remove button work on their own; ProseMirror
        // would select the block under them.
        stopEvent: (event) => event.target instanceof Element && !!event.target.closest("a, button"),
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

function blockIn(doc: PMNode): { node: PMNode; pos: number } | null {
  let found: { node: PMNode; pos: number } | null = null;
  doc.forEach((node, pos) => {
    if (!found && node.type.name === "linkedFiles") found = { node, pos };
  });
  return found;
}

/**
 * Add files to the message's block, or put the block in: at the end of the
 * message, above the quoted original. One undo step. The caret and the focus
 * stay where they are, since an upload can finish while the user types.
 */
export function insertFileLinks(editor: Editor, links: readonly FileLink[], label: string, opts: OwnTextOptions = {}): boolean {
  if (editor.isDestroyed) return false;
  const { state } = editor;
  const tr = closeHistory(state.tr);
  const block = blockIn(state.doc);
  if (block) {
    tr.setNodeAttribute(block.pos, "links", mergeFileLinks(block.node.attrs.links as FileLink[], links));
  } else {
    tr.insert(quoteStart(state.doc, opts) ?? state.doc.content.size, state.schema.nodes.linkedFiles.create({ links: [...links], label }));
  }
  editor.view.dispatch(tr);
  return true;
}
