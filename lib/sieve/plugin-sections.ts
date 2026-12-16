/**
 * Sections a plugin adds to the filters script through the
 * onSieveScriptGenerate transform, marked like this:
 *
 *   # BEGIN category-tabs (managed by the Inbox Category Tabs plugin)
 *   if header :contains "from" ["example.com"] { setflag "$category-social"; }
 *   elsif ...
 *   # END category-tabs
 *
 * The parser keeps them aside verbatim instead of reading their blocks as
 * external rules: read that way, an if/elsif chain came back split into
 * loose blocks, without its end marker and without the `require` it needs,
 * and the next save was refused. The generator writes them back as they
 * were, with the capabilities they use, and the save decides per section
 * whether its plugin writes it again, it stays, or it goes
 * (lib/filters/plugin-section-owners.ts).
 */

import { lineAt, pastLine, topLevelCommentLines } from '@/lib/sieve/scan';

/** One plugin section as the script had it. */
export interface PluginSection {
  /** The id after BEGIN, the plugin's id when a plugin wrote it. */
  id: string;
  /** From the BEGIN line to the END line, both included, without the line break after it. */
  text: string;
  /** Capabilities the section uses, for the script's `require`. */
  requires: string[];
}

const BEGIN_RE = /^#[ \t]*BEGIN[ \t]+([A-Za-z0-9._-]+)[ \t]+\(managed by [^\r\n]*\)[ \t]*$/;
const END_RE = /^#[ \t]*END[ \t]+([A-Za-z0-9._-]+)[ \t]*$/;

interface Found {
  id: string;
  /** Offset of the BEGIN line. */
  start: number;
  /** Offset just past the END line and its line break. */
  end: number;
  text: string;
}

/**
 * The complete sections of `content`, in order. Both markers must be
 * comment lines at the top level of the script (lib/sieve/scan): a rule's
 * value or an auto-reply can hold the same lines inside a string, and read
 * as a section they would be written back as live Sieve.
 */
function findSections(content: string): Found[] {
  const lines = topLevelCommentLines(content);
  const found: Found[] = [];
  for (let k = 0; k < lines.length; k++) {
    const start = lines[k];
    const begin = BEGIN_RE.exec(lineAt(content, start));
    // The BEGIN line needs a line after it.
    if (!begin || content.indexOf('\n', start) === -1) continue;
    const id = begin[1];
    let j = k + 1;
    while (j < lines.length && END_RE.exec(lineAt(content, lines[j]))?.[1] !== id) j++;
    if (j === lines.length) continue;
    const endLine = lines[j];
    const end = pastLine(content, endLine);
    found.push({ id, start, end, text: content.slice(start, endLine) + lineAt(content, endLine) });
    k = j;
  }
  return found;
}

// What a section can use that needs a `require`, by the command, test or
// tag that uses it. Read with strings and comments blanked out.
const CAPABILITY_USES: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:setflag|addflag|removeflag|hasflag)\b|:flags\b/, 'imap4flags'],
  [/\bfileinto\b/, 'fileinto'],
  [/:create\b|\bmailboxexists\b/, 'mailbox'],
  [/:mailboxid\b/, 'mailboxid'],
  [/:specialuse\b|\bspecialuse_exists\b/, 'special-use'],
  [/:copy\b/, 'copy'],
  [/\breject\b/, 'reject'],
  [/\bereject\b/, 'ereject'],
  [/\bvacation\b/, 'vacation'],
  [/\benvelope\b/, 'envelope'],
  [/\bbody\b/, 'body'],
  [/:regex\b/, 'regex'],
  [/:(?:value|count)\b/, 'relational'],
  [/\b(?:currentdate|date)\b/, 'date'],
  [/(?:^|[;{}]\s*)set\b|\bstring\b/m, 'variables'],
  [/\binclude\b/, 'include'],
  [/\bnotify\b|\bvalid_notify_method\b/, 'enotify'],
  [/\bduplicate\b/, 'duplicate'],
  [/\b(?:addheader|deleteheader)\b/, 'editheader'],
  [/:(?:mime|anychild)\b/, 'mime'],
  [/\bspamtest\b/, 'spamtest'],
  [/\bvirustest\b/, 'virustest'],
  [/\bihave\b/, 'ihave'],
];

/** The capabilities `text` uses that a `require` must name. */
export function sectionRequires(text: string): string[] {
  const structural = text
    .replace(/^text:[ \t]*\r?\n[\s\S]*?^\.\r?$/gm, '""')
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/#[^\r\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const found: string[] = [];
  for (const [re, capability] of CAPABILITY_USES) {
    if (re.test(structural) && !found.includes(capability)) found.push(capability);
  }
  // Variables in a string need "variables" too.
  if (/\$\{[^}]+\}/.test(text) && !found.includes('variables')) found.push('variables');
  return found;
}

/**
 * The complete plugin sections in `content` (both markers present, same id),
 * and `content` without them.
 */
export function extractPluginSections(content: string): { cleaned: string; sections: PluginSection[] } {
  const sections: PluginSection[] = [];
  let cleaned = '';
  let cursor = 0;
  for (const found of findSections(content)) {
    cleaned += content.slice(cursor, found.start);
    cursor = found.end;
    sections.push({ id: found.id, text: found.text, requires: sectionRequires(found.text) });
  }
  return { cleaned: cleaned + content.slice(cursor), sections };
}

/** `content` without the plugin sections that have both markers. */
export function stripPluginSections(content: string): string {
  return extractPluginSections(content).cleaned;
}

/**
 * `content` without the sections whose id `drop` picks; the others stay
 * byte for byte. A blank line written before a dropped section goes with it.
 */
export function dropPluginSections(content: string, drop: (id: string) => boolean): string {
  let out = '';
  let cursor = 0;
  for (const found of findSections(content)) {
    if (!drop(found.id)) continue;
    // The line break before the section, unless an earlier section took it.
    const leadLength = content.slice(cursor, found.start).match(/\r?\n$/)?.[0].length ?? 0;
    const leadStart = found.start - leadLength;
    // That line break ends a blank line: the blank line goes with the section.
    const blankBefore = leadLength > 0 && (leadStart === 0 || content[leadStart - 1] === '\n');
    out += content.slice(cursor, blankBefore ? leadStart : found.start);
    cursor = found.end;
  }
  return out + content.slice(cursor);
}

/** The ids of the complete sections in `content`, in order. */
export function pluginSectionIds(content: string): string[] {
  return findSections(content).map((found) => found.id);
}
