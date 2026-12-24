// @vitest-environment node
/**
 * Where the app shows received mail and files, and what holds the device
 * policies there (Organisation > Devices: No downloads, No printing; there
 * is no "No copy"). Kept here, next to the guard that fails when a new
 * frame appears, so the next render path is checked against it.
 *
 * | Where | No downloads | No printing |
 * | --- | --- | --- |
 * | Reader frame (email-body-frame.tsx via email-viewer.tsx), also pop-out windows and the Pro tab (both render EmailViewer); plugin onRenderEmailBody, TNEF and nested messages go through it | the frame's policy layer (buildEmailFrameDocument → framePolicyStyle), the policy pass on the mail's CSS (restrictPolicyCssOnNode), blockMediaSaving inside the frame | print buttons hidden; the frame's @media print blanks it; Ctrl+P prints the app's note (DevicePolicyHost, app/print.css) |
 * | Conversation view (thread-conversation-view.tsx) | the same frame and the same three | the same |
 * | Attached message and HTML attachment previews (eml-preview.tsx, file-preview-modal.tsx; sandbox="", no script) | the policy layer in their own document (attachmentFrameDocument) and the pass; right-click "Save image as" inside them is open (owner's call: overlay, pixels or no preview) | the frame's @media print, hidden buttons, Ctrl+P blanked |
 * | Image and PDF previews, attachment thumbnails, Files app previews | the page-wide blocker (DevicePolicyHost) and, before it, noMediaSavingProps on the image wrappers; pdf.js instead of the browser's PDF viewer; no Download or new tab | hidden buttons; pdf.js path; Ctrl+P blanked |
 * | Video and audio | controlsList=nodownload, no picture-in-picture (restrictMediaControls) | - |
 * | Reply quote in the composer (quoted-html.ts, a shadow root in the app page) | the page-wide blocker (events cross the shadow boundary), the no-save rules in the shadow root | Ctrl+P blanked |
 * | Draft body images in the composer (TipTap, inline attachments) | the page-wide blocker, strictest account (the composer has no marker) | Ctrl+P blanked |
 * | Plugin HTML in the app page (sanitizePluginBodyHtml), structured-mail cards | the page-wide blocker | Ctrl+P blanked; ui.print refused |
 * | Plugin slot frames (host-bridge.ts, the sandbox runtime inside) | the runtime refuses the context menu and dragging and adds the no-save CSS when the host says "No downloads" (strictest account), for every tier. That stops the person using the frame, not the plugin's own code, which can turn it off (plugins are trusted code), and a frame a plugin builds inside its own escapes it | ui.print refused; Ctrl+P blanked |
 * | Office editor (document-host.tsx), the operator's sidebar apps (sidebar-app-frames-host.tsx) | the server tells the editor (DisableExport and the like); sidebar apps are the operator's own sites, not mail | the same |
 * | PDF preview frame (file-preview-modal.tsx) | not used under No downloads or No printing (pdf.js instead) | the same |
 * | Print copies (print-file.ts, the plugin print frame) | not needed: the print path; with only No downloads on, saving as PDF stays possible (documented) | never opened under No printing |
 * | Desktop app | Electron loads the same web app; no own document | the same |
 *
 * In the app page the page-wide blocker covers every render path by
 * default: a region marked with DEVICE_ACCOUNT_ATTR follows its account,
 * the rest the strictest signed-in account. A frame doesn't send its
 * events to the page, so each frame document has to carry the policy
 * itself: this test fails when a file starts building a frame (an
 * `<iframe` element, `createElement('iframe')`, `srcDoc=`, `.srcdoc =`)
 * without being listed below with how it does, or why it needs nothing.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';

const ROOT = process.cwd();

/** Every file that builds a frame from a string, and the text in it that shows how the policy reaches the frame. */
const FRAMES: Record<string, { holds: RegExp; why: string }> = {
  'components/email/email-body-frame.tsx': { holds: /blockMediaSaving\(/, why: 'renders the reader frame; the document comes from buildEmailFrameDocument' },
  'components/email/email-viewer.tsx': { holds: /buildEmailFrameDocument\(/, why: 'the reader' },
  'components/email/thread-conversation-view.tsx': { holds: /buildEmailFrameDocument\(/, why: 'the conversation view' },
  'components/files/eml-preview.tsx': { holds: /attachmentFrameDocument\(/, why: 'an attached message' },
  'components/files/file-preview-modal.tsx': { holds: /attachmentFrameDocument\(/, why: 'an HTML attachment; its PDF frame is only used while neither No downloads nor No printing is on (pdfViaPdfJs)' },
  'components/documents/document-host.tsx': { holds: /useStrictestDevices\(\)\.noDownloads/, why: 'the office editor: the server tells it the policy' },
  'components/layout/sidebar-app-frames-host.tsx': { holds: /useStrictestDevices\(\)\.noDownloads/, why: "the operator's sidebar apps, not mail" },
  'lib/plugin-sandbox/declared-fetch.ts': { holds: /iframe\.hidden = true/, why: "no content: a hidden frame whose document is the plugin's own list of servers, to send its requests from" },
  'lib/plugin-sandbox/host-bridge.ts': { holds: /noDownloads: getStrictestDevices\(\)\.noDownloads/, why: "a plugin's frame: its runtime follows No downloads (SlotInit.noDownloads)" },
  'lib/print-pdf.ts': { holds: /createElement\('iframe'\)/, why: 'a PDF print copy: printing is refused under No printing before it opens' },
  'lib/print-file.ts': { holds: /frame\.srcdoc = doc/, why: 'a print copy: printing is refused under No printing before it opens' },
  'lib/plugin-sandbox/host-api-print.ts': { holds: /canPrintAnywhere\(\)/, why: 'a plugin print copy, refused under No printing' },
};

const FRAME = /srcDoc=|\.srcdoc\s*=|<iframe\b|createElement\(\s*['"]iframe/;

/**
 * The source without its comments, so a comment that names a frame doesn't
 * count. Parsed and printed by TypeScript: a `/*` inside a string or a
 * regular expression (an `accept="image/*"`) is no comment.
 */
function code(text: string, name = 'file.tsx'): string {
  if (!FRAME.test(text)) return '';
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, false, name.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  return ts.createPrinter({ removeComments: true }).printFile(source);
}

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '__tests__' || name.startsWith('.')) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

describe('the guard', () => {
  it('reads past a comment opener inside a string, and skips comments only', () => {
    expect(FRAME.test(code('const accept = "image/*";\nexport const X = () => <iframe srcDoc="x" />; // */\n'))).toBe(true);
    expect(FRAME.test(code('// <iframe> in a comment\nexport const Y = 1;\n/* <iframe> */\n'))).toBe(false);
  });
});

describe('frames that show received content', () => {
  const found = ['app', 'components', 'hooks', 'lib', 'stores']
    .flatMap((dir) => sources(join(ROOT, dir)))
    .filter((file) => FRAME.test(code(readFileSync(file, 'utf8'), file)))
    .map((file) => relative(ROOT, file).replace(/\\/g, '/'))
    .sort();

  it('are each listed with how the device policy reaches them', () => {
    expect(found.filter((file) => !FRAMES[file])).toEqual([]);
  });

  it('still hold the policy the way the list says', () => {
    const lost = Object.entries(FRAMES)
      .filter(([file, { holds }]) => !found.includes(file) || !holds.test(readFileSync(join(ROOT, file), 'utf8')))
      .map(([file, { why }]) => `${file} (${why})`);
    expect(lost).toEqual([]);
  });
});
