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

/** One plugin section as the script had it. */
export interface PluginSection {
  /** The id after BEGIN, the plugin's id when a plugin wrote it. */
  id: string;
  /** From the BEGIN line to the END line, both included, without the line break after it. */
  text: string;
  /** Capabilities the section uses, for the script's `require`. */
  requires: string[];
}

const SECTION_SOURCE = String.raw`^#[ \t]*BEGIN[ \t]+(?<id>[A-Za-z0-9._-]+)[ \t]+\(managed by [^\r\n]*\)[ \t]*\r?\n[\s\S]*?^#[ \t]*END[ \t]+\k<id>[ \t]*(?:\r?\n|$)`;

const sectionRe = () => new RegExp(SECTION_SOURCE, 'gm');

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
  const cleaned = content.replace(sectionRe(), (match: string, ...rest: unknown[]) => {
    const id = (rest[rest.length - 1] as { id: string }).id;
    const text = match.replace(/\r?\n$/, '');
    sections.push({ id, text, requires: sectionRequires(text) });
    return '';
  });
  return { cleaned, sections };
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
  const re = new RegExp(String.raw`(?<lead>\r?\n)?` + SECTION_SOURCE, 'gm');
  return content.replace(re, (match: string, ...rest: unknown[]) => {
    const { lead, id } = rest[rest.length - 1] as { lead?: string; id: string };
    const offset = rest[rest.length - 3] as number;
    if (!drop(id)) return match;
    // The section starts a line: the lead is only the blank line before it.
    const startsLine = offset === 0 || /\n$/.test(content.slice(0, offset));
    if (lead !== undefined && !startsLine) return lead;
    return '';
  });
}

/** The ids of the complete sections in `content`, in order. */
export function pluginSectionIds(content: string): string[] {
  return [...content.matchAll(sectionRe())].map((m) => m.groups!.id);
}
