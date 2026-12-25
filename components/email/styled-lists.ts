import { Extension } from "@tiptap/core";

import { styledBlockAttributes } from "@/components/email/styled-block-attributes";

/**
 * Keeps the `style` of lists and list items, as the composer already does for
 * paragraphs and headings. A draft written by another client, an automation or
 * a template can space its lists and items itself; without this, opening it to
 * proofread drops that spacing and what is sent is not what was written.
 */
export const StyledLists = Extension.create({
  name: "styledLists",

  addGlobalAttributes() {
    return [
      {
        types: ["bulletList", "orderedList", "listItem"],
        attributes: { style: styledBlockAttributes.style },
      },
    ];
  },
});
