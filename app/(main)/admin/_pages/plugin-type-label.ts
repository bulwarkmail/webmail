import type { Translate } from '@/lib/admin/extension-grants';

/**
 * What a plugin's manifest type means, for the admin pages: the raw values
 * (`ui-extension`, `hook`) are developer words.
 */
export function pluginTypeLabel(type: string | null | undefined, t: Translate): string {
  switch (type) {
    case 'ui-extension': return t('type_ui_extension');
    case 'hook': return t('type_hook');
    case 'sidebar-app': return t('type_sidebar_app');
    case 'theme': return t('type_theme');
    default: return t('type_plugin');
  }
}
