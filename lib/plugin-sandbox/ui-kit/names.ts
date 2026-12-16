// The names `require('@plugin-host/ui')` hands a plugin, and the kit's
// version. Kept apart from the components so a background frame
// (background-kit.ts) can offer the same names without loading them;
// plugin-ui-kit.test.ts checks this list against the kit.

/** Bumped when a component is added or its props change in a way plugins can see. */
export const KIT_VERSION = 4;

export const KIT_NAMES: readonly string[] = Object.freeze([
  'Alert', 'Badge', 'BarButton', 'Breadcrumbs', 'Button', 'Card', 'ChatInput', 'Checkbox', 'Chip', 'ColorDot',
  'ColorSwatchPicker', 'Combobox', 'DateField', 'DetailHeading', 'DetailList', 'DetailRow', 'DialogButtons',
  'DiffView', 'Divider', 'EmptyState', 'ErrorState', 'Field', 'FileButton', 'FileIcon', 'Heading', 'Icon', 'InfoBar',
  'Input', 'KIT_VERSION', 'Link', 'LinkButton', 'List', 'ListRow', 'Loading', 'Markdown', 'Menu', 'Page', 'PageHeader',
  'Panel', 'ProgressBar', 'Row', 'RowAction', 'SearchInput', 'Section', 'SectionHeader', 'Segmented', 'Select',
  'SettingRow', 'SidebarEmpty', 'SidebarRow', 'Skeleton', 'Spinner', 'Stack', 'Switch', 'Table', 'Tabs', 'TagInput',
  'Text', 'Textarea', 'TimeField', 'Toolbar', 'ToolbarButton', 'ToolbarSpacer', 'Tooltip', 'useSlotProps',
]);
