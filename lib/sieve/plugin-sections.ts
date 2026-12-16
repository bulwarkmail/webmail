/**
 * Sections a plugin adds to the filters script through the
 * onSieveScriptGenerate transform, marked like this:
 *
 *   # BEGIN category-tabs (managed by the Inbox Category Tabs plugin)
 *   if header :contains "from" ["example.com"] { setflag "$category-social"; }
 *   elsif ...
 *   # END category-tabs
 *
 * The transform writes the section again on every save, so the parser
 * leaves it out instead of reading its blocks as external rules: read that
 * way, an if/elsif chain came back split into loose blocks, without its end
 * marker and without the `require` it needs, and the next save was refused.
 * A section whose plugin is gone (or not started yet) goes with the next
 * save, which is what removing the plugin should do.
 */
const SECTION_RE = /^#[ \t]*BEGIN[ \t]+([A-Za-z0-9._-]+)[ \t]+\(managed by [^\r\n]*\)[ \t]*\r?\n[\s\S]*?^#[ \t]*END[ \t]+\1[ \t]*(?:\r?\n|$)/gm;

/** `content` without the plugin sections that have both markers. */
export function stripPluginSections(content: string): string {
  return content.replace(SECTION_RE, '');
}
