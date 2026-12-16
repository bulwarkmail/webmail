// Data a plugin hands the host to draw with the app's own components: reader
// notices, sidebar section rows, message detail rows, keyword badges, the
// slots it offers right now. Each surface checks and caps what it gets
// (surface-data.ts); nothing here is drawn as HTML.

import type { ApiMethods } from './api-method';
import { setReaderNotices } from './reader-notices';
import { setSidebarSection } from './sidebar-sections';
import { checkKeywordBadges, setKeywordBadges } from './keyword-badges';
import { setOfferedSlots } from './slot-narrowing';

export const SURFACE_METHODS: ApiMethods = {
  // The plugin's notices for one message, replacing what it showed there:
  // drawn in the reader like the email-banner slot, so its permission.
  'ui.setReaderNotices': { permission: 'ui:email-banner', run: (plugin, args) => { setReaderNotices(plugin.id, args[0], args[1]); } },
  // The plugin's sidebar section as rows the host draws, in place of a
  // sidebar-section frame: the same place, so the same permission.
  'ui.setSidebarSection': { permission: 'ui:sidebar-widget', run: (plugin, args) => { setSidebarSection(plugin, args[0]); } },
  // Badges on list rows for keywords, drawn without asking the plugin per
  // row: they say nothing the keywords don't, so the list's permission.
  // Which of its declared slots the plugin offers now; it can only take
  // slots away, so no permission beyond what each slot already needs.
  'ui.setOfferedSlots': { permission: null, run: (plugin, args) => { setOfferedSlots(plugin.id, args[0]); } },
  'ui.setKeywordBadges': { permission: 'ui:message-list', run: (plugin, args) => { setKeywordBadges(plugin, checkKeywordBadges(args[0])); } },
};
