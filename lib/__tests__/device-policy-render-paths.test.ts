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
 * | Print copies (print-file.ts, the plugin print frame) | not needed: the print path; with only No downloads on, saving as PDF stays possible (documented) | never opened under No printing |
 * | Desktop app | Electron loads the same web app; no own document | the same |
 *
 * In the app page the page-wide blocker covers every render path by
 * default: a region marked with DEVICE_ACCOUNT_ATTR follows its account,
 * the rest the strictest signed-in account. A frame doesn't send its
 * events to the page, so each frame document has to carry the policy
 * itself: this test fails when a file starts building a frame (`srcDoc=`,
 * `.srcdoc =`) without being listed below with how it does.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();

/** Every file that builds a frame from a string, and the text in it that shows how the policy reaches the frame. */
const FRAMES: Record<string, { holds: RegExp; why: string }> = {
  'components/email/email-body-frame.tsx': { holds: /blockMediaSaving\(/, why: 'renders the reader frame; the document comes from buildEmailFrameDocument' },
  'components/email/email-viewer.tsx': { holds: /buildEmailFrameDocument\(/, why: 'the reader' },
  'components/email/thread-conversation-view.tsx': { holds: /buildEmailFrameDocument\(/, why: 'the conversation view' },
  'components/files/eml-preview.tsx': { holds: /attachmentFrameDocument\(/, why: 'an attached message' },
  'components/files/file-preview-modal.tsx': { holds: /attachmentFrameDocument\(/, why: 'an HTML attachment' },
  'lib/print-file.ts': { holds: /frame\.srcdoc = doc/, why: 'a print copy: printing is refused under No printing before it opens' },
  'lib/plugin-sandbox/host-api-print.ts': { holds: /canPrintAnywhere\(\)/, why: 'a plugin print copy, refused under No printing' },
};

const FRAME = /srcDoc=|\.srcdoc\s*=/;

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '__tests__' || name.startsWith('.')) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

describe('frames that show received content', () => {
  const found = ['app', 'components', 'hooks', 'lib', 'stores']
    .flatMap((dir) => sources(join(ROOT, dir)))
    .filter((file) => FRAME.test(readFileSync(file, 'utf8')))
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
