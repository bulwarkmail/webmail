import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { StyledTable, StyledTableCell, StyledTableHeader, StyledTableRow, TablePaste } from '../../table-paste';

/** An editor with the composer's table configuration (rich-text-editor.tsx), its fallback styling included. */
export function makeTableEditor(content = '<p></p>') {
  return new Editor({
    element: document.createElement('div'),
    extensions: [
      StarterKit,
      StyledTable.configure({
        resizable: true,
        HTMLAttributes: {
          border: '1',
          cellpadding: '6',
          cellspacing: '0',
          width: '100%',
          style: 'width:100%;border-collapse:collapse;',
        },
      }),
      StyledTableRow,
      StyledTableHeader.configure({
        HTMLAttributes: {
          style: 'padding:6px 8px;border:1px solid #ccc;background-color:#f5f5f5;color:#1f2937;text-align:left;',
        },
      }),
      StyledTableCell.configure({
        HTMLAttributes: {
          style: 'padding:6px 8px;border:1px solid #ccc;vertical-align:top;',
        },
      }),
      TablePaste,
    ],
    content,
  });
}
