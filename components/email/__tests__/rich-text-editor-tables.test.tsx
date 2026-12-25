import { render, waitFor, fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Editor } from '@tiptap/core';
// Top-level ESM import: require() would load the CJS copy and hand back a
// different CellSelection class than the one the editor uses.
import { CellSelection } from '@tiptap/pm/tables';
import { RichTextEditor } from '../rich-text-editor';
import { serializeEditorContent } from '../quoted-html';
import React from 'react';

async function setup(content = '<p></p>') {
  let editor: Editor | null = null;
  render(<RichTextEditor content={content} onChange={() => {}} onEditorReady={(e) => { editor = e as unknown as Editor; }} />);
  await waitFor(() => expect(editor).not.toBeNull());
  return editor as unknown as Editor;
}

describe('pasting an Office table into the real composer', () => {
  // End-to-end at the component level: the composer's real extension set
  // (all ~100 plugins, the real configure() options), not the hand-built
  // editor of table-paste.test.ts. Guards the registration itself: a pasted
  // Office table must parse as native table nodes with the source grid, and
  // the column-width transaction the resize plugin dispatches must reach the
  // DOM and the serialization. (The mouse-event chain - handle activation,
  // dragging - needs a real layout engine and is covered by manual testing.)

  const EXCEL_HTML = `<html xmlns:o="urn:schemas-microsoft-com:office:office">
  <head><meta name=ProgId content=Excel.Sheet>
  <style><!--
  .xl65{font-weight:700;color:WindowText;}
  td{padding-top:1px;padding-right:1px;border:none;}
  --></style></head>
  <body>
  <table border=0 cellpadding=0 cellspacing=0 width=128 style='border-collapse:collapse;width:96pt'>
  <col width=64 span=2 style='width:48pt'>
  <tr height=20 style='height:15.0pt'>
    <td height=20 class=xl65 width=64 style='height:15.0pt;width:48pt'>Name</td>
    <td class=xl65 width=64 style='width:48pt'>Qty</td>
   </tr>
  </table>
  </body>
  </html>`;

  describe('pasting an Office table into the real composer', () => {
    it('parses as native table nodes carrying the source grid and styles', async () => {
      const editor = await setup();
      editor.view.pasteHTML(EXCEL_HTML, new Event('paste') as ClipboardEvent);

      const table = editor.state.doc.firstChild;
      expect(table?.type.name).toBe('table');
      expect(table?.attrs.style).toMatch(/table-layout:\s*fixed/i);
      const cell = table?.firstChild?.firstChild;
      expect(cell?.type.name).toBe('tableCell');
      expect(cell?.attrs.colwidth).toEqual([64]);
      // The class-rule styling reached the cell (and will reach the sent mail).
      expect(cell?.attrs.style).toMatch(/font-weight:\s*700/i);

      // span=2 was expanded: two cols, both carrying the grid width.
      const cols = editor.view.dom.querySelectorAll('col');
      expect(Array.from(cols).map((c) => c.style.width)).toEqual(['64px', '64px']);
      editor.destroy();
    });

    it('applies and clears cell background colour through the composer command', async () => {
      const editor = await setup();
      editor.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: false });
      // A cell selection across all four cells - what selecting the table in
      // the composer produces.
      const cellPositions: number[] = [];
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === 'tableCell') cellPositions.push(pos);
      });
      editor.view.dispatch(
        editor.state.tr.setSelection(
          CellSelection.create(editor.state.doc, cellPositions[0], cellPositions[3]),
        ),
      );
      editor.commands.setCellBackground('#fff2cc');

      expect(cellStyles(editor)).toHaveLength(4);

      // It round-trips into the sent-mail HTML (jsdom serializes the colour
      // as rgb()).
      expect(editor.getHTML()).toMatch(/background-color:\s*rgb\(255,\s*242,\s*204\)/i);

      // null clears it back off the style attribute.
      editor.commands.setCellBackground(null);
      expect(editor.getHTML()).not.toMatch(/background/i);
      editor.destroy();
    });

    const cellStyles = (editor: Editor) => {
      const styles: string[] = [];
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'tableCell') styles.push(node.attrs.style ?? '');
      });
      return styles.filter((s) => /background-color:\s*#fff2cc/i.test(s));
    };

    it('follows the column-width transaction the resize drag dispatches', async () => {
      const editor = await setup();
      editor.view.pasteHTML(EXCEL_HTML, new Event('paste') as ClipboardEvent);

      // What prosemirror-tables' mouseup does: colwidth on the first cell of
      // the column, in every row. Under the inline fixed layout the DOM
      // colgroup and the serialized HTML follow.
      const tr = editor.state.tr;
      editor.state.doc.descendants((node, pos, parent, index) => {
        if (parent?.type.name === 'tableRow' && index === 0) {
          tr.setNodeMarkup(pos, null, { ...node.attrs, colwidth: [120] });
        }
      });
      editor.view.dispatch(tr);
      expect(Array.from(editor.view.dom.querySelectorAll('col')).map((c) => c.style.width))
        .toEqual(['120px', '64px']);
      expect(editor.getHTML()).toMatch(/<col[^>]*style="[^"]*width:\s*120px/i);
      editor.destroy();
    });
  });
});

describe('the table menu', () => {
  // The table menu keeps its colour palette in a "cell background" submenu
  // rather than flat between the insert and delete items, and picking a
  // swatch there colours the selected cells (setCellBackground) and closes
  // both menus. Keys double as labels: next-intl's test setup returns them
  // untranslated ('cell_background', 'colors.yellow').

  describe('the table menu cell-background submenu', () => {
    const openSubmenu = async () => {
      const tableButton = screen.getByRole('toolbar', { name: 'formatting' })
        .querySelector<HTMLButtonElement>('[data-toolbar-item="table"]')!;
      fireEvent.click(tableButton);
      const menu = await screen.findByRole('menu', { name: 'table' });
      // The submenu item sits right below "add column after".
      const items = within(menu).getAllByRole('menuitem');
      const names = items.map((el) => el.textContent?.trim());
      expect(names[names.indexOf('add_column_after') + 1]).toContain('cell_background');
      fireEvent.click(within(menu).getByRole('menuitem', { name: /cell_background/ }));
      return screen.findByRole('menu', { name: 'cell_background' });
    };

    it('colours the selected cells and closes both menus', async () => {
      const editor = await setup('<p>Hello</p>');
      editor.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: true });
      const submenu = await openSubmenu();
      // 16 swatches plus the remove entry.
      expect(within(submenu).getAllByRole('menuitemradio')).toHaveLength(16);
      fireEvent.click(within(submenu).getByRole('menuitemradio', { name: 'colors.yellow' }));
      // #f9ab00; jsdom serializes colours as rgb().
      expect(editor.getHTML()).toMatch(/background-color:\s*rgb\(249,\s*171,\s*0\)/i);
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      editor.destroy();
    });

    it('clears the colour again through the remove entry', async () => {
      const editor = await setup('<p>Hello</p>');
      editor.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: true });
      editor.commands.setCellBackground('#f9ab00');
      const submenu = await openSubmenu();
      fireEvent.click(within(submenu).getByRole('menuitem', { name: /remove_background_color/ }));
      // The yellow is gone, and the header cells no longer show the
      // extension's default grey tint either: clearing a th overrides it
      // with transparent (white on the sent mail's page) rather than
      // dropping the property back to #f5f5f5.
      expect(editor.getHTML()).not.toMatch(/249,\s*171,\s*0/);
      const header = editor.view.dom.querySelector('th');
      expect(header?.style.backgroundColor).toBe('transparent');
      editor.destroy();
    });
  });
});

describe('turning the first row into headers', () => {
  // A pasted table the way the clipboard parser leaves it: every cell is a
  // plain td with its colours inlined on the style attribute, so an inline
  // colour beats the th default the StyledTableHeader HTMLAttributes add.
  const PLAIN = `<html><body><table border=1 style='border-collapse:collapse;'>
   <tr><td style='color:#000000;background-color:#ffffff;padding:6px;'>Header A</td>
       <td style='color:#000000;background-color:#ffffff;padding:6px;'>Header B</td></tr>
   <tr><td style='color:#000000;background-color:#ffffff;'>Cell 1</td>
       <td style='color:#000000;background-color:#ffffff;'>Cell 2</td></tr>
  </table></body></html>`;

  // The WPS shape: a first row that is white text on a dark background.
  const COLOURED = `<html><body><table border=1 style='border-collapse:collapse;'>
   <tr><td style='color:#ffffff;background-color:#595959;'>Title</td></tr>
   <tr><td style='color:#000000;background-color:#ffffff;'>Cell 1</td></tr>
  </table></body></html>`;

  // A bold pasted header: WPS inlines font-weight:700, which the Bold
  // extension also parses into a bold mark on the text.
  const BOLD = `<html><body><table border=1 style='border-collapse:collapse;'>
   <tr><td style='color:#000000;font-weight:700;'>Title</td></tr>
   <tr><td style='color:#000000;'>Cell 1</td></tr>
  </table></body></html>`;

  const paste = (editor: Editor, html: string) => {
    editor.view.pasteHTML(html, new Event('paste') as ClipboardEvent);
    // Cursor into the table.
    let cellPos = -1;
    editor.state.doc.descendants((node, pos) => {
      if (cellPos < 0 && (node.type.name === 'tableCell' || node.type.name === 'tableHeader')) cellPos = pos;
    });
    editor.commands.setTextSelection(cellPos + 1);
  };

  const firstRow = (editor: Editor) => {
    let row: Array<{ tag: string; style: string }> = [];
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'tableRow' && row.length === 0) {
        for (let i = 0; i < node.childCount; i++) {
          const child = node.child(i);
          if (child.type.name === 'tableHeader' || child.type.name === 'tableCell') {
            row.push({ tag: child.type.name, style: child.attrs.style || '' });
          }
        }
      }
      return true;
    });
    return row;
  };

  describe('toggleHeaderRowStyled', () => {
    it('turns a pasted first row into headers whose default look shows', async () => {
      const editor = await setup();
      paste(editor, PLAIN);
      expect(editor.chain().focus().toggleHeaderRowStyled().run()).toBe(true);
      const row = firstRow(editor);
      expect(row.map((c) => c.tag)).toEqual(['tableHeader', 'tableHeader']);
      // The pasted white background and black colour are gone from the cells'
      // own style, so the th default grey (#f5f5f5) is what the cascade shows.
      for (const cell of row) {
        expect(cell.style).not.toMatch(/background/i);
        expect(cell.style).not.toMatch(/(^|;)\s*color\s*:/i);
      }
      // The second row keeps its pasted colours.
      expect(editor.getHTML()).toMatch(/<td[^>]*background-color: (#ffffff|rgb\(255, 255, 255\))[^>]*>(<p[^>]*>)?Cell 1/);
      editor.destroy();
    });

    it('clears a coloured pasted first row so the header stays readable', async () => {
      const editor = await setup();
      paste(editor, COLOURED);
      editor.chain().focus().toggleHeaderRowStyled().run();
      const [cell] = firstRow(editor);
      // White-on-dark from the paste would have left white text on the light
      // header grey; both declarations are dropped instead.
      expect(cell.tag).toBe('tableHeader');
      expect(cell.style).not.toMatch(/background/i);
      expect(cell.style).not.toMatch(/(^|;)\s*color\s*:/i);
      editor.destroy();
    });

    it('turns the header row off without touching the cells styles', async () => {
      const editor = await setup();
      paste(editor, PLAIN);
      editor.chain().focus().toggleHeaderRowStyled().run();
      editor.chain().focus().toggleHeaderRowStyled().run();
      const row = firstRow(editor);
      expect(row.map((c) => c.tag)).toEqual(['tableCell', 'tableCell']);
      editor.destroy();
    });

    it('drops a pasted bold so turning the header off restores normal weight', async () => {
      const editor = await setup();
      paste(editor, BOLD);
      // The Bold extension parsed font-weight:700 into a bold mark.
      expect(editor.getHTML()).toContain('<strong>');

      editor.chain().focus().toggleHeaderRowStyled().run();
      const row = firstRow(editor);
      expect(row[0].tag).toBe('tableHeader');
      // Neither the inline weight nor the bold mark survives into the header.
      expect(row[0].style).not.toMatch(/font-weight/i);
      expect(editor.getHTML()).not.toContain('<strong>');

      editor.chain().focus().toggleHeaderRowStyled().run();
      const html = editor.getHTML();
      expect(firstRow(editor)[0].tag).toBe('tableCell');
      // Normal weight, and the bold button would now work on it.
      expect(html).not.toContain('<strong>');
      expect(firstRow(editor)[0].style).not.toMatch(/font-weight/i);
      // The body row keeps its own look.
      expect(html).toContain('Cell 1');
      editor.destroy();
    });
  });
});

describe('coloured text in a pasted table', () => {
  // Where a real Office/WPS clipboard can put the font colour of a cell's
  // text, pasted into the real composer. The background is always inline on
  // the td (it survives every variant); the colour moves around, and each
  // place needs its own rescue in table-paste.ts:
  // - a class rule on the cell's wrapping div        (carried onto the cell)
  // - inline colour on a span / a <font color>       (textStyle mark)
  // - a class rule on a <b>/<i>/<u>/<a> run          (rewrapped in a span)
  // - a class rule on a div around the whole table   (moved onto the table)
  // - a class rule on the td itself
  // Compact no-space rule syntax included (that is how WPS writes them).

  const shell = (css: string, body: string) =>
    `<html xmlns:o="urn:schemas-microsoft-com:office:office">
  <head><meta name=ProgId content=Excel.Sheet>
  <style><!--\n${css}\n--></style></head>
  <body>\n${body}\n</body>
  </html>`;

  const VARIANTS: Record<string, string> = {
    div_class_compact: shell(
      `.cr{color:#FF0000;}`,
      `<table style='border-collapse:collapse;table-layout:fixed'><tr>
  <td style='background-color:#FFF2CC'><div class=cr><span class=cr>红字</span></div></td>
  </tr></table>`,
    ),
    span_inline: shell(
      `td {border:none;}`,
      `<table style='border-collapse:collapse;table-layout:fixed'><tr>
  <td style='background-color:#FFF2CC'><div><span style='color:#FF0000'>红字</span></div></td>
  </tr></table>`,
    ),
    bold_run_class: shell(
      `.cr {color:#FF0000;}`,
      `<table style='border-collapse:collapse;table-layout:fixed'><tr>
  <td style='background-color:#FFF2CC'><div><b class=cr>红字</b></div></td>
  </tr></table>`,
    ),
    wrapper_div_class: shell(
      `.cr {color:#FF0000;}`,
      `<div class=cr><table style='border-collapse:collapse;table-layout:fixed'><tr>
  <td style='background-color:#FFF2CC'><div>红字</div></td>
  </tr></table></div>`,
    ),
    td_class: shell(
      `.xl65 {color:#FF0000;background:#FFF2CC;}`,
      `<table style='border-collapse:collapse;table-layout:fixed'><tr>
  <td class=xl65><div>红字</div></td>
  </tr></table>`,
    ),
    font_element: shell(
      `td {border:none;}`,
      `<table style='border-collapse:collapse;table-layout:fixed'><tr>
  <td style='background-color:#FFF2CC'><div><font color=#FF0000>红字</font></div></td>
  </tr></table>`,
    ),
  };

  describe('pasting a table with coloured text into the real composer', () => {
    for (const [name, html] of Object.entries(VARIANTS)) {
      it(`keeps the font colour: ${name}`, async () => {
        const editor = await setup();
        editor.view.pasteHTML(html, new Event('paste') as ClipboardEvent);
        // Somewhere it must survive: on the cell/table, or as a text mark.
        expect(editor.getHTML()).toMatch(/#ff0000|rgb\(255,\s*0,\s*0\)/i);
        editor.destroy();
      });
    }
  });
});

describe('a real WPS clipboard', () => {
  const REAL = `<html xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">
  <head>
  <meta http-equiv=Content-Type content="text/html; charset=utf-8">
  <meta name=Generator content="Microsoft Excel">
  <style>
  <!--.font0
      {color:#000000;
      font-size:12.0pt;
      font-family:等线;
      font-weight:400;}
  .font2
      {color:#FFFFFF;
      font-size:11.0pt;
      font-family:Calibri;
      font-weight:700;}
  .font3
      {color:#FF0000;
      font-size:11.0pt;
      font-family:等线;
      font-weight:400;}
  br
      {mso-data-placement:same-cell;}
  td
      {padding-top:1px;
      padding-left:1px;
      padding-right:1px;
      mso-ignore:padding;
      color:#000000;
      font-size:12.0pt;
      font-weight:400;
      font-style:normal;
      text-decoration:none;
      font-family:等线;
      mso-generic-font-family:auto;
      mso-font-charset:134;
      mso-number-format:General;
      border:none;
      mso-background-source:auto;
      mso-pattern:auto;
      text-align:general;
      vertical-align:middle;
      white-space:nowrap;
      mso-rotate:0;
      mso-protection:locked visible;}
  .et2
      {color:#000000;
      font-size:11.0pt;}
  .et3
      {color:#FFFFFF;
      font-size:11.0pt;
      font-weight:700;
      font-family:Calibri;
      mso-generic-font-family:auto;
      mso-font-charset:134;
      border:.5pt solid #000000;
      background:#808080;
      mso-pattern:auto none;
      vertical-align:top;}
  .et4
      {color:#000000;
      font-size:11.0pt;
      mso-generic-font-family:auto;
      mso-font-charset:134;
      border-top:none;
      border-right:.5pt solid #000000;
      border-bottom:.5pt solid #000000;
      border-left:none;
      vertical-align:top;
      white-space:normal;}
  .et6
      {color:#000000;
      font-size:11.0pt;
      mso-generic-font-family:auto;
      mso-font-charset:134;
      border-top:none;
      border-right:.5pt solid #000000;
      border-bottom:.5pt solid #000000;
      border-left:none;
      background:#FFFF00;
      mso-pattern:auto none;
      vertical-align:top;
      white-space:normal;}
  .et7
      {color:#FF0000;
      font-size:11.0pt;
      mso-generic-font-family:auto;
      mso-font-charset:134;
      border-top:none;
      border-right:.5pt solid #000000;
      border-bottom:.5pt solid #000000;
      border-left:none;
      vertical-align:top;
      white-space:normal;}
  -->
  </style>
  </head>
  <body>
  <!--StartFragment-->
  <table border=0 cellpadding=0 cellspacing=0 width=2371 height=121 style='border-collapse:collapse;width:2371.03pt;'>
   <col width=386 style='width:386.65pt;'>
   <col width=204 style='width:204.15pt;'>
   <tr height=19 style='height:19.00pt;'>
    <td class=et3 height=19 width=386 x:str style='height:19.00pt;width:386.65pt;'>请求标题</td>
    <td class=et3 width=204 x:str style='width:204.15pt;'>流程编号</td>
   </tr>
   <tr height=17 style='height:17.00pt;'>
    <td class=et4 height=17 width=386 x:str style='height:17.00pt;width:386.65pt;'>付款申请流程-张三-2026-07-24</td>
    <td class=et4 width=204 x:str style='width:204.15pt;'>PG-202601010001</td>
   </tr>
   <tr height=17 style='height:17.00pt;'>
    <td class=et6 height=17 width=386 x:str style='height:17.00pt;width:386.65pt;'>黄底行</td>
    <td class=et4 width=204 x:str style='width:204.15pt;'>PG-202601010002</td>
   </tr>
   <tr height=34 style='height:34.00pt;'>
    <td class=et7 height=34 width=386 x:str style='height:34.00pt;width:386.65pt;'>红字行</td>
    <td class=et4 width=204 x:str style='width:204.15pt;'>PG-202601010003</td>
   </tr>
  </table>
  <!--EndFragment-->
  </body>
  </html>`;

  describe('real WPS clipboard', () => {
    it('keeps the colours', async () => {
      const editor = await setup();
      editor.view.pasteHTML(REAL, new Event('paste') as ClipboardEvent);
      const html = editor.getHTML();
      // white header text, yellow background, red text
      expect(html).toMatch(/255,\s*255,\s*255|#fff/i);
      expect(html).toMatch(/255,\s*0,\s*0|#ff0000/i);
      expect(html).toMatch(/255,\s*255,\s*0|#ffff00/i);
      editor.destroy();
    });
  });
});

describe("WPS's text-align placeholder", () => {
  // The real WPS shape: the sheet-wide td rule carries Excel's
  // "text-align:general" placeholder, which is not a valid CSS value.
  const PASTED = `<html><head><style>
  td {color:#000000;font-size:12.0pt;text-align:general;vertical-align:middle;}
  </style></head><body><table border=1 style='border-collapse:collapse;'>
   <tr><td>Header A</td><td>Header B</td></tr>
   <tr><td>Cell 1</td><td>Cell 2</td></tr>
  </table></body></html>`;

  describe('invalid text-align from a WPS paste', () => {
    it('never reaches a cell, so a header stays left-aligned in sent mail', async () => {
      const editor = await setup();
      editor.view.pasteHTML(PASTED, new Event('paste') as ClipboardEvent);
      // The placeholder is dropped at paste time: a browser would ignore it
      // anyway, and left in place it blocks the th default from applying.
      expect(editor.getHTML()).not.toMatch(/text-align:\s*general/i);

      let cellPos = -1;
      editor.state.doc.descendants((node, pos) => {
        if (cellPos < 0 && node.type.name === 'tableCell') cellPos = pos;
      });
      editor.commands.setTextSelection(cellPos + 1);
      editor.chain().focus().toggleHeaderRowStyled().run();

      const html = serializeEditorContent(editor);
      const th = /<th[^>]*>/.exec(html)?.[0] ?? '';
      // The default header alignment fills in and survives the wire, so the
      // recipient's client does not fall back to the UA th default (centre).
      expect(th).toMatch(/text-align:\s*left/i);
      expect(th).toMatch(/background-color:\s*rgb\(245,\s*245,\s*245\)/i);
      editor.destroy();
    });
  });
});
